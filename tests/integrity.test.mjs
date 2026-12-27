import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import vm from "node:vm";
import ts from "typescript";

// Execute the actual TS source with only server framework, storage and DB dependencies replaced.
function load(file, stubs = {}, exposed = []) {
  const filePath = resolve(file);
  const nativeRequire = createRequire(filePath);
  const src = readFileSync(filePath,"utf8") + exposed.map(name => `\nexport { ${name} };`).join("");
  const code = ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const module = {exports:{}};
  const require = name => Object.hasOwn(stubs,name) ? stubs[name] : nativeRequire(name);
  vm.runInThisContext(`(function(require,module,exports,__dirname,__filename){${code}\n})`,{filename:filePath})(require,module,module.exports,dirname(filePath),filePath);
  return module.exports;
}

const form = (fields) => { const fd = new FormData(); for (const [k,v] of Object.entries(fields)) fd.set(k,v); return fd; };
const redirects = [];

test("live session requires matching version/role, existing user and current SSO grant; local admin remains valid", () => {
  const {currentSession,isSsoAdmin}=load("src/lib/sessionPolicy.ts");
  const claim = {uid:"a",sv:3,role:"ADMIN",name:"old"};
  const user = {id:"a",sessionVersion:3,role:"ADMIN",name:"updated",rolePending:false,forcePasswordChange:false,authSource:"LOCAL",ssoSub:null,ssoUsername:null};
  const oldSub = process.env.SSO_ADMIN_SUBS, oldName = process.env.SSO_ADMIN_USERNAMES;
  try {
    process.env.SSO_ADMIN_SUBS="subject-a";
    process.env.SSO_ADMIN_USERNAMES="legacy";
    assert.equal(currentSession(claim,user).name,"updated");
    assert.equal(currentSession(claim,null),null);
    assert.equal(currentSession(claim,{...user,sessionVersion:4}),null);
    assert.equal(currentSession(claim,{...user,role:"PARENT"}),null);
    assert.equal(currentSession(claim,{...user,forcePasswordChange:true}).mcp,true);
    assert.equal(currentSession(claim,{...user,authSource:"SSO",ssoSub:"different",ssoUsername:"legacy"}),null);
    assert.equal(currentSession(claim,{...user,authSource:"SSO",ssoSub:"subject-a",ssoUsername:"changed"}).role,"ADMIN");
    delete process.env.SSO_ADMIN_SUBS;
    assert.equal(isSsoAdmin("old","LEGACY"),true);
    process.env.SSO_ADMIN_USERNAMES="";
    assert.equal(currentSession(claim,{...user,authSource:"SSO",ssoSub:"old",ssoUsername:"legacy"}),null);
  } finally {
    if (oldSub === undefined) delete process.env.SSO_ADMIN_SUBS; else process.env.SSO_ADMIN_SUBS=oldSub;
    if (oldName === undefined) delete process.env.SSO_ADMIN_USERNAMES; else process.env.SSO_ADMIN_USERNAMES=oldName;
  }
});

test("server role guard enforces fresh database state and restricted accounts",async()=>{
  const {currentSession}=load("src/lib/sessionPolicy.ts");
  const claim={uid:"a",sv:3,role:"PARENT",name:"old"};
  const user={id:"a",sessionVersion:3,role:"PARENT",name:"new",rolePending:false,forcePasswordChange:true,authSource:"LOCAL",ssoSub:null,ssoUsername:null};
  const {requireRole}=load("src/lib/auth.ts",{
    "next/headers":{cookies:async()=>({get:()=>({value:"fixture"})})},
    "next/navigation":{redirect:path=>{throw Error(path)}},
    "./jwt":{verifySessionToken:async()=>claim,SESSION_COOKIE:"fixture"},
    "./db":{db:{user:{findUnique:async()=>user}}},
    "./sessionPolicy":{currentSession},
  });
  await assert.rejects(requireRole("PARENT"),/change-password/);
  user.forcePasswordChange=false;user.rolePending=true;
  await assert.rejects(requireRole("PARENT"),/welcome/);
  user.rolePending=false;user.sessionVersion++;
  await assert.rejects(requireRole("PARENT"),/login/);
});

test("safe internal redirect rejects control chars and external origins",()=>{
  const {safeInternalPath}=load("src/lib/safePath.ts");
  assert.equal(safeInternalPath("/parent?next=%2Ftutors"),"/parent?next=%2Ftutors");
  for (const bad of ["//example.invalid","/\t/example.invalid","/\n/example.invalid","/\\example.invalid","https://example.invalid","/\x00/path"]) assert.equal(safeInternalPath(bad),"/");
});

const materials=load("src/lib/materials.ts");
const upload=load("src/lib/uploadPolicy.ts",{"./materials":materials});
const png=Buffer.from([137,80,78,71,13,10,26,10,0,0]);

test("upload receipt validates ownership, kind, signature, expiration and declared size",()=>{
  const old=process.env.AUTH_SECRET;process.env.AUTH_SECRET="fixture-only-upload-test";
  try {
    const fields={uid:"uid",kind:"card",name:"staging-card-"+"a".repeat(32)+".png",size:png.length,exp:Date.now()+60000};
    const receipt=upload.createUploadReceipt(fields);
    assert.deepEqual(upload.readUploadReceipt(receipt,"uid","card"),fields);
    assert.equal(upload.readUploadReceipt(receipt,"other","card"),null);
    assert.equal(upload.readUploadReceipt(receipt,"uid","transcript"),null);
    assert.equal(upload.readUploadReceipt(receipt+"x","uid","card"),null);
    assert.equal(upload.readUploadReceipt(upload.createUploadReceipt({...fields,exp:Date.now()-1}),"uid","card"),null);
    assert.equal(upload.readUploadReceipt(upload.createUploadReceipt({...fields,size:upload.MAX_MATERIAL_SIZE+1}),"uid","card"),null);
    assert.equal(upload.validMaterialBytes(png,".png"),true);
    assert.equal(upload.validMaterialBytes(Buffer.from("<html>"),".png"),false);
  } finally {if(old===undefined)delete process.env.AUTH_SECRET;else process.env.AUTH_SECRET=old;}
});

test("studentCard file fallback saves actual file; staged receipt requires metadata and immutable final key",async()=>{
  const old=process.env.AUTH_SECRET;process.env.AUTH_SECRET="fixture-only-upload-test";
  let configured=false;let meta={size:png.length,contentType:"image/png"};const saved=[];
  const {resolveUpload}=load("src/app/actions/tutor.ts",{
    "fs/promises":{mkdir:async()=>{},writeFile:async(name,bytes)=>saved.push({name,bytes})},
    "next/cache":{revalidatePath:()=>{}},"next/navigation":{redirect:()=>{}},
    "@/lib/db":{},"@/lib/auth":{},"@/lib/cos":{cosConfigured:()=>configured,putObjectBuffer:async(name,bytes)=>saved.push({name,bytes}),inspectObject:async()=>meta,getObjectBuffer:async()=>png},
    "@/lib/materials":materials,"@/lib/rateLimit":{},"@/lib/transactions":{},"@/lib/uploadPolicy":upload,
  },["resolveUpload"]);
  try {
    const local=await resolveUpload(form({studentCard:new File([png],"fixture.png")}),"card","uid");
    assert.match(local,/^card-/);assert.equal(saved.length,1);
    assert.equal(saved[0].bytes.equals(png),true);
    configured=true;
    const stage="staging-card-"+"a".repeat(32)+".png";
    const token=upload.createUploadReceipt({uid:"uid",kind:"card",name:stage,size:png.length,exp:Date.now()+60000});
    const final=await resolveUpload(form({studentCardKey:token}),"card","uid");
    assert.notEqual(final,stage);assert.equal(saved[1].name,final);
    await assert.rejects(resolveUpload(form({studentCardKey:token}),"card","other"),/凭证/);
    meta={size:png.length+1,contentType:"image/png"};
    await assert.rejects(resolveUpload(form({studentCardKey:token}),"card","uid"),/大小/);
  } finally {if(old===undefined)delete process.env.AUTH_SECRET;else process.env.AUTH_SECRET=old;}
});

function harness(auditStatus="APPROVED") {
  let state={demand:"OPEN",app:"PENDING",order:null,notifications:[]}, tail=Promise.resolve();
  let failNotify=false;
  const tutor={userId:"t-user",auditStatus,user:{role:"TUTOR",rolePending:false,forcePasswordChange:false}};
  const demand=()=>({id:"d",parentId:"p",status:state.demand,reviewStatus:"APPROVED",code:"D",subject:{name:"Math"}});
  const application=()=>({id:"a",demandId:"d",tutorId:"t",status:state.app,demand:demand(),tutor});
  const serializable=fn=>{
    const run=tail.then(async()=>{
      const before=structuredClone(state);
      const tx={
        demand:{findUnique:async()=>demand(),updateMany:async({where,data})=>{if(where.status!==state.demand)return {count:0};state.demand=data.status;return{count:1}}},
        application:{findUnique:async()=>application(),updateMany:async({where,data})=>{if(where.id && where.status===state.app){state.app=data.status;return{count:1}};if(!where.id&&where.status===state.app){state.app=data.status;return{count:1}};return{count:0}},findMany:async()=>state.app==="PENDING"?[application()]:[]},
        order:{create:async({data})=>{state.order={...data,id:"o"};return state.order;}},
      };
      try{return await fn(tx)}catch(e){state=before;throw e}
    });
    tail=run.catch(()=>{});return run;
  };
  const actions=load("src/app/actions/demand.ts",{
    "next/cache":{revalidatePath:()=>{}},"next/navigation":{redirect:path=>redirects.push(path)},
    "@/lib/auth":{requireRole:async()=>({uid:"p"})},"@/lib/codes":{orderCode:()=>"O"},"@/lib/rateLimit":{rateLimit:()=>true},
    "@/lib/transactions":{serializable,notifyTx:async(_tx,_u,_t,message)=>{if(failNotify)throw Error("fixture-notify-failed");state.notifications.push(message)}},
  });
  return {actions,state:()=>state,fail:()=>{failNotify=true}};
}

test("non-approved tutor cannot create order; closing and matching serialize and do not overwrite",async()=>{
  const waiting=harness("PENDING");
  await waiting.actions.acceptApplicationAction(form({applicationId:"a"}));
  assert.equal(waiting.state().order,null);
  for (const [first,second] of [["acceptApplicationAction","closeDemandAction"],["closeDemandAction","acceptApplicationAction"]]) {
    const h=harness();
    const fd=form({demandId:"d",applicationId:"a"});
    await Promise.all([h.actions[first](fd),h.actions[second](fd)]);
    const state=h.state();
    if(first==="acceptApplicationAction"){assert.equal(state.demand,"MATCHED");assert.equal(state.app,"ACCEPTED");assert.ok(state.order);}
    else {assert.equal(state.demand,"CLOSED");assert.equal(state.app,"REJECTED");assert.equal(state.order,null);}
    assert.equal(state.notifications.length,1);
  }
});

test("notification failure rolls back matching mutation in transaction",async()=>{
  const h=harness();h.fail();
  await assert.rejects(h.actions.acceptApplicationAction(form({applicationId:"a"})),/fixture-notify-failed/);
  assert.equal(h.state().demand,"OPEN");assert.equal(h.state().app,"PENDING");assert.equal(h.state().order,null);
});

test("serializable wrapper retries only transaction conflicts",async()=>{
  let attempts=0;
  const db={ $transaction:async(fn,options)=>{assert.equal(options.isolationLevel,"Serializable");if(++attempts<3)throw Object.assign(new Error("conflict"),{code:"P2034"});return fn({});} };
  const {serializable}=load("src/lib/transactions.ts",{"./db":{db},"@prisma/client":{Prisma:{TransactionIsolationLevel:{Serializable:"Serializable"}}}});
  assert.equal(await serializable(async()=>"ok"),"ok");assert.equal(attempts,3);
  attempts=0;db.$transaction=async()=>{attempts++;throw new Error("ordinary");};
  await assert.rejects(serializable(async()=>{}),/ordinary/);assert.equal(attempts,1);
});

test("review deduplicates with composite unique constraint and writes aggregate once",async()=>{
  let count=0,aggregateWrites=0,notices=0;
  const tx={order:{findUnique:async()=>({parentId:"p",status:"FINISHED",tutorId:"t",tutor:{userId:"t-user"},code:"O"})},
    review:{createMany:async({skipDuplicates})=>{assert.equal(skipDuplicates,true);if(count)return{count:0};count++;return{count:1}},aggregate:async()=>({_avg:{rating:4},_count:{_all:1}})},
    tutorProfile:{update:async()=>{aggregateWrites++;}}
  };
  const {submitReviewAction}=load("src/app/actions/order.ts",{
    "next/cache":{revalidatePath:()=>{}},"@/lib/auth":{requireRole:async()=>({uid:"p"})},
    "@/lib/transactions":{serializable:fn=>fn(tx),notifyTx:async()=>{notices++;}}
  });
  await submitReviewAction(form({orderId:"o",rating:"4"}));await submitReviewAction(form({orderId:"o",rating:"4"}));
  assert.equal(count,1);assert.equal(aggregateWrites,1);assert.equal(notices,1);
  assert.match(readFileSync("prisma/schema.prisma","utf8"),/@@unique\(\[orderId, authorRole\]\)/);
});

test("hCaptcha CSP and upload body limit configured; seed rejects unapproved production setup",()=>{
  const config=readFileSync("next.config.ts","utf8");
  assert.match(config,/script-src[^\n]*hcaptcha/);assert.match(config,/frame-src[^\n]*hcaptcha/);
  assert.match(config,/bodySizeLimit: "22mb"/);
  const seed=readFileSync("prisma/seed.mjs","utf8");
  assert.match(seed,/SEED_ALLOW_DEMO_RESET/);
  assert.match(seed,/process\.exit\(1\)/);
});
