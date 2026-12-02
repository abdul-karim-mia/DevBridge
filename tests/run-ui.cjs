const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
(async () => {
  const browser = process.argv[2];
  if (!browser) throw Error('Usage: node tests/run-ui.cjs <Chrome/Chromium executable>');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devbridge-ui-'));
  const bundle = await fs.readFile(path.join(__dirname, '../dist/sidebar.js'), 'utf8');
  const css = await fs.readFile(path.join(__dirname, '../media/sidebar.css'), 'utf8');
  try {
    for (const width of [180, 260, 480, 640]) {
      const theme = width === 480 ? 'light' : width === 640 ? 'high-contrast' : 'dark';
      const html =
        '<!doctype html><html><head><meta charset="utf-8"><style>html{width:' +
        width +
        'px}:root{--vscode-foreground:' +
        (theme === 'light' ? '#222' : '#ddd') +
        ';--vscode-sideBar-background:' +
        (theme === 'light' ? '#fafafa' : '#181818') +
        ';--vscode-font-family:Arial;--vscode-font-size:13px;--vscode-panel-border:#777;--vscode-descriptionForeground:' +
        (theme === 'light' ? '#555' : '#aaa') +
        ';--vscode-button-background:#1769aa;--vscode-button-foreground:white;--vscode-button-secondaryBackground:' +
        (width === 260 ? '#181818' : '#555') +
        ';--vscode-button-secondaryForeground:#fff;--vscode-input-background:' +
        (theme === 'light' ? '#fff' : '#252525') +
        ';--vscode-input-foreground:' +
        (theme === 'light' ? '#222' : '#ddd') +
        ';--vscode-focusBorder:#2686ef;--vscode-list-activeSelectionBackground:#24507a;--vscode-list-activeSelectionForeground:#fff;--vscode-testing-iconPassed:#4a9e69;--vscode-textLink-foreground:#298eea;--vscode-errorForeground:#da6868}body{background:var(--vscode-sideBar-background)}' +
        css +
        '</style></head><body><main id="app"></main><script>let messages=[],saved={};window.acquireVsCodeApi=()=>({postMessage:m=>messages.push(m),getState:()=>saved,setState:v=>saved=v});</script><script>' +
        bundle.replace(/<\/script/gi, '<\\/script') +
        '</script><script>' +
        'try{const assert=(ok,m)=>{if(!ok)throw Error(m)};const send=(type,data)=>window.dispatchEvent(new MessageEvent("message",{data:{type,...data}}));const button=t=>[...(document.querySelector("dialog[open]")||document).querySelectorAll("button")].find(b=>b.textContent.trim()===t||b.getAttribute("aria-label")===t);const click=t=>{const b=button(t);assert(b,"Missing button "+t);b.click()};const now=Date.now();const agentId="0123456789abcdef",approvalId="f42e7845-3cee-4028-b73d-aaf398edc69d";const state={status:"Online",busy:false,connected:true,joined:false,provider:"ngrok",transport:"SSE",preset:"Developer",endpoint:"https://example.test/mcp",workspaces:[{name:"DevBridge",kind:"editor"}],agents:1,pausedAgents:0,activeRequests:2,queuedRequests:1,jobs:1,activity:[],notice:"",error:"",connection:{phase:"online",step:6,detail:"HTTP 401 instance matched",checkedAt:now,latency:12,steps:[]},rules:{read:"allow",edit:"allow",delete:"ask",execute:"ask",gitWrite:"ask",external:"ask"},agentCards:[{id:agentId,name:"ChatGPT",mode:"Direct URL",expires:now+3600000,permanent:false,paused:false,lastSeen:now,roots:["DevBridge"],available:1}],captureDetails:true,records:[{id:1,tool:"read",hasDetail:true,revision:2,requestPreview:"hello.txt",responsePreview:"tool response preview",time:now,agentId,agent:"ChatGPT",workspace:"DevBridge",operation:"file.read",status:"ok",duration:10},{id:2,time:now,agentId,agent:"ChatGPT",workspace:"DevBridge",operation:"git.status",status:"ok",duration:20}],approvals:[{id:approvalId,agentId,agent:"ChatGPT",workspace:"DevBridge",operation:"command.run",created:now,expires:now+60000,reviewing:false}],jobCards:[{id:approvalId,owner:"ChatGPT",state:"running",started:now,exitCode:null,label:"npm test",revision:1,characters:10}]};send("state",{state,form:null});assert(button("Connect agent")||button("+ Connect agent"),"Home action missing");assert(document.querySelector(".metrics"),"Metrics missing");assert(document.querySelectorAll(".tab svg").length===5,"Real navigation SVGs");assert(document.querySelector(".tab svg").getBoundingClientRect().width>=22,"Navigation icon size");const ctx=document.createElement("canvas").getContext("2d");const lum=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);const data=ctx.getImageData(0,0,1,1).data;return [0,1,2].reduce((sum,i)=>{const v=data[i]/255;return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4)},0)};const ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);if(!matchMedia("(forced-colors: active)").matches){const style=getComputedStyle(button("Restart")),panel=getComputedStyle(document.body).backgroundColor;assert(ratio(style.color,style.backgroundColor)>=4.5,"Secondary text contrast");assert(ratio(style.borderTopColor,panel)>=3,"Secondary boundary contrast");assert(style.backgroundColor!==panel,"Secondary fill differs from panel");}click("Restart");assert(messages.at(-1).action==="restart","Restart action");click("Agents");click("Pause");assert(messages.at(-1).action==="agentPause"&&messages.at(-1).id===agentId,"Pause action");click("More actions");click("Rotate");assert(messages.at(-1).action==="agentRotate","Rotation action");click("Access");assert(document.querySelector(".permission-edit-row"),"Inline permission editor");document.querySelector("[data-focus=permission-shell-allow]").click();assert(document.querySelector("[data-focus=permission-save]").disabled===false,"Permission draft is dirty");click("Save permissions");assert(messages.at(-1).type==="savePermissions"&&messages.at(-1).next.shell==="allow"&&messages.at(-1).base.shell==="ask","Validated local permission save");send("permissionsSaved",{});state.shellPermission="allow";send("state",{state,form:null});assert(document.querySelector("[data-focus=permission-save]").disabled,"Saved permission draft");const form={id:approvalId,title:"Permissions",fields:[{key:"shellPermission",label:"Shell execution (all agents)",kind:"segments",options:[{label:"Allow",value:"allow"},{label:"Ask",value:"ask"},{label:"Deny",value:"block"}]}],initial:{shellPermission:"ask"},submit:"Save"};send("state",{state,form});click("Allow");document.querySelector("form").dispatchEvent(new Event("submit",{cancelable:true}));assert(messages.at(-1).values.shellPermission==="allow","Saved shell permission submission");send("state",{state,form:null});click("Activity");const filter=document.querySelector("input[type=search]");filter.value="file.read";filter.dispatchEvent(new Event("input"));assert(document.querySelectorAll(".trace-card").length===1,"Activity filter");const trace=document.querySelector(".trace-toggle");assert(trace.getAttribute("aria-expanded")==="false","Collapsed by default");trace.click();assert(messages.at(-1).type==="inspectDetail"&&messages.at(-1).id===1,"Inspect detail message");send("inspection",{kind:"trace",id:1,value:{id:1,revision:2,request:{text:"hello.txt",characters:9,truncated:false},response:{text:"full retained response",characters:22,truncated:true}}});assert(document.querySelectorAll(".payload-code").length===1,"Response tab");click("Request");assert(document.querySelector(".payload-code").textContent==="hello.txt","Request tab");click("Response");assert(document.querySelector(".trace-detail").textContent.includes("full retained response"),"Response content");assert(document.querySelector(".trace-detail").textContent.includes("not stored"),"Truncation notice");const payloadNode=document.querySelector(".payload-code");payloadNode.focus();send("activity",{state:{...state,activeRequests:3}});assert(document.querySelector(".trace-toggle").getAttribute("aria-expanded")==="true","Preserve expansion on live state");assert(document.querySelector(".payload-code")===payloadNode&&document.activeElement===payloadNode,"Payload node and focus preserved");click("Copy");assert(messages.at(-1).type==="copyInspection"&&messages.at(-1).kind==="response","Local copy action");click("Pause feed");const newRecord={...state.records[0],id:3};send("activity",{state:{...state,records:[newRecord,...state.records]}});assert(document.querySelectorAll(".trace-card").length===1,"Paused call feed");click("Resume feed");assert(document.querySelectorAll(".trace-card").length===2,"Resume call feed");click("Processes");document.querySelector(".trace-toggle").click();assert(messages.at(-1).type==="inspectJob"&&messages.at(-1).id===approvalId,"Inspect process log");send("inspection",{kind:"job",id:approvalId,value:{id:approvalId,state:"running",revision:1,text:"first output",dropped:0,characters:12,exitCode:null}});assert(document.querySelector(".process-console").textContent==="first output","Live process output");const consoleNode=document.querySelector(".process-console");click("Following");assert(document.querySelector(".process-console").dataset.follow==="false","Follow toggle");send("inspection",{kind:"job",id:approvalId,value:{id:approvalId,state:"running",revision:2,text:"first output\\nnext output",dropped:0,characters:24,exitCode:null}});assert(document.querySelector(".process-console")===consoleNode&&document.querySelector(".process-console").textContent.includes("next output"),"Live log update with stable console");click("Stop process");assert(messages.at(-1).action==="jobStop","Stop process");assert(document.querySelector(".page").scrollWidth<=document.querySelector(".page").clientWidth+1,"Activity horizontal overflow");assert(![...document.querySelectorAll(".tab")].some(b=>b.textContent.includes("Approvals")),"Approvals tab removed");const approvalForm={id:approvalId,title:"Agent requests command.run",detail:"Complete arguments",fields:[],initial:{},submit:"Allow once",cancelLabel:"Deny",danger:true};send("state",{state,form:approvalForm});assert(document.querySelector(".review").textContent==="Complete arguments","Inline approval review");click("Deny");assert(messages.at(-1).type==="cancel","Inline deny action");send("state",{state,form:null});click("Settings");assert(saved.page==="Settings","Tab persistence");const connectForm={id:approvalId,title:"Connect agent",fields:[{key:"client",label:"AI client",kind:"tabs",options:[{value:"chatgpt",label:"ChatGPT",description:"Private URL"},{value:"claude",label:"Claude",description:"JSON config"},{value:"gemini",label:"Gemini",description:"Private URL"},{value:"token",label:"Custom",description:"Choose format"}]},{key:"format",label:"Connection format",kind:"select",options:[{value:"json",label:"JSON"},{value:"bearer",label:"Bearer"}],when:{key:"client",values:["token"]}},{key:"lifetime",label:"Lifetime",kind:"segments",options:[{value:"timed",label:"Timed"},{value:"until-revoked",label:"Until revoked"}]},{key:"hours",label:"Hours",kind:"number",min:1,max:168,when:{key:"lifetime",values:["timed"]}}],initial:{client:"claude",format:"json",lifetime:"timed",hours:8},submit:"Create & copy"};send("state",{state,form:connectForm});assert(document.querySelectorAll(".client-tab").length===4,"Client tabs");assert(document.querySelectorAll(".client-tab svg").length===4,"Client logo SVGs");assert(document.querySelector(".client-tab svg").getBoundingClientRect().width>=26,"Client logo size");assert(document.querySelector("#field-format").closest(".field").hidden,"Custom format hidden");click("ChatGPT");assert(document.querySelector(".client-help").textContent==="Private URL","Client help");click("Custom");assert(!document.querySelector("#field-format").closest(".field").hidden,"Custom format shown");const format=document.querySelector("#field-format");format.value="bearer";format.dispatchEvent(new Event("change"));click("Until revoked");assert(document.querySelector("#field-hours").closest(".field").hidden,"Lifetime conditional");document.querySelector("form").dispatchEvent(new Event("submit",{cancelable:true}));assert(messages.at(-1).values.client==="token"&&messages.at(-1).values.format==="bearer","Custom credential selection");send("state",{state,form:null});const setup={id:approvalId,kind:"oauth-setup",title:"Connect Claude Web",fields:[],initial:{},submit:"Done",expiresAt:now+60000,copyActions:[{key:"clientId",label:"Client ID"},{key:"clientSecret",label:"Client secret"},{key:"endpoint",label:"MCP URL"}]};send("state",{state,form:setup});assert(document.querySelector("dialog[open]")&&document.querySelector("#app").inert,"Shared modal isolates background");click("Copy Client secret");assert(messages.at(-1).type==="copyForm"&&messages.at(-1).id===approvalId&&messages.at(-1).key==="clientSecret","Bound credential copy");send("formCopied",{id:"other",key:"clientSecret"});assert(!document.querySelector(".popup-copy-status").textContent,"Ignore stale copy feedback");send("formCopied",{id:approvalId,key:"clientSecret"});assert(document.querySelector(".popup-copy-status").textContent==="Client secret copied to clipboard.","Clipboard feedback");const authId="e1dc8145-280c-42d1-b435-f38d53566113";const oauthForm={id:authId,kind:"oauth-approval",title:"Authorize connection",description:"Review connection",review:{client:"Claude Web",agent:"Claude Web · fixture",comparison:"DEADBEEF",callback:"https://claude.ai/api/mcp/auth_callback",workspaces:["DevBridge"],permissions:[{label:"Read",decision:"allow"},{label:"Edit",decision:"ask"},{label:"Delete",decision:"block"}],lifetime:"Until revoked",warning:"Review shell access"},fields:[{key:"matches",label:"I verified that the browser code matches.",kind:"checkbox",required:true}],initial:{matches:false},submit:"Authorize",cancelLabel:"Deny",expiresAt:now+60000};send("state",{state,form:oauthForm});assert(document.querySelectorAll("dialog[open]").length===1&&document.querySelector(".verification-code strong").textContent==="DEADBEEF","OAuth replaces setup without stacking");assert(document.querySelectorAll(".popup-review-row").length===4,"OAuth permissions and workspace");const dialog=document.querySelector("dialog");assert(dialog.getBoundingClientRect().width<=innerWidth,"Responsive dialog width");assert(dialog.querySelector(".popup-content").scrollWidth<=dialog.querySelector(".popup-content").clientWidth+1,"Dialog content overflow");assert(document.activeElement.textContent==="Deny","Safe initial focus");dialog.dispatchEvent(new Event("cancel",{cancelable:true}));assert(messages.at(-1).type==="cancel"&&messages.at(-1).id===authId,"Escape denies current request");send("state",{state,form:null});assert(!document.querySelector("dialog")&&!document.querySelector("#app").inert,"Modal removed and background restored");send("state",{state,form:oauthForm});const matches=document.querySelector("#field-matches");matches.checked=true;matches.dispatchEvent(new Event("change"));document.querySelector("#popup-form").dispatchEvent(new Event("submit",{cancelable:true}));assert(messages.at(-1).type==="submit"&&messages.at(-1).id===authId&&messages.at(-1).values.matches===true,"Explicit code confirmation");send("state",{state,form:null});click("Home");assert(document.querySelector(".page").scrollWidth<=document.querySelector(".page").clientWidth+1,"Horizontal overflow");const navNode=document.querySelector(".tabs");send("activity",{state:{...state,activeRequests:3}});assert([...document.querySelectorAll(".metric strong")].some(n=>n.textContent==="3")&&document.querySelector(".tabs")===navNode,"Incremental dashboard update");click("Activity");const calls=Array.from({length:100},(_,i)=>({...state.records[0],id:1000+i,operation:"file.read",revision:1}));send("activity",{state:{...state,records:calls}});click("Tool calls");const first=document.querySelector(".trace-card");const start=performance.now();for(let i=0;i<20;i++)send("activity",{state:{...state,records:calls,activeRequests:i}});const elapsed=performance.now()-start;assert(document.querySelector(".trace-card")===first,"Stable 100-row feed");assert(elapsed<4000,"20 snapshots exceeded fixture budget: "+elapsed);document.body.dataset.benchmark=elapsed.toFixed(1);const result=document.createElement("div");result.id="ui-test-pass";result.textContent="PASS";document.body.append(result);}catch(e){const result=document.createElement("div");result.id="ui-test-fail";result.textContent=e.stack;document.body.append(result);}</script></body></html>';
      const fixture = path.join(root, 'fixture-' + width + '.html');
      const inner = path.join(root, 'inner-' + width + '.html');
      await fs.writeFile(
        inner,
        html.replace(
          '</body>',
          '<script>parent.postMessage({pass:!!document.getElementById("ui-test-pass"),error:document.getElementById("ui-test-fail")?.textContent,elapsed:document.body.dataset.benchmark,width:innerWidth},"*")</script></body>',
        ),
      );
      await fs.writeFile(
        fixture,
        '<!doctype html><html><body><iframe src="inner-' +
          width +
          '.html" width="' +
          width +
          '" height="900" style="border:0"></iframe><script>addEventListener("message",e=>{const d=e.data;const n=document.createElement("div");n.id=d.pass&&d.width===' +
          width +
          '?"ui-test-pass":"ui-test-fail";n.textContent=d.pass&&d.width===' +
          width +
          '?"PASS":d.error||"Incorrect viewport "+d.width;document.body.append(n);document.body.dataset.benchmark=d.elapsed||"";});</script></body></html>',
      );
      const { stdout } = await exec(
        browser,
        [
          '--headless',
          '--disable-gpu',
          '--disable-extensions',
          '--no-first-run',
          '--disable-background-networking',
          '--no-default-browser-check',
          '--user-data-dir=' + path.join(root, 'profile-' + width),
          '--window-size=' + width + ',1000',
          '--virtual-time-budget=5000',
          ...(theme === 'high-contrast' ? ['--force-high-contrast'] : []),
          '--dump-dom',
          new URL('file:///' + fixture.replace(/\\/g, '/')).href,
        ],
        { timeout: 35000, maxBuffer: 4_000_000, windowsHide: true },
      );
      if (!stdout.includes('<div id="ui-test-pass">PASS</div>')) {
        const fail = stdout.match(/<div id="ui-test-fail">([\s\S]*?)<\/div>/)?.[1];
        throw Error(width + 'px: ' + (fail || 'Browser fixture did not complete'));
      }
      const elapsed = stdout.match(/data-benchmark="([0-9.]+)"/)?.[1];
      console.log(
        'Sidebar Chromium fixture passed at ' +
          width +
          'px (' +
          theme +
          ' theme), 20 refreshes / 100 calls: ' +
          (elapsed || 'unavailable') +
          ' ms',
      );
    }
  } finally {
    await fs
      .rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
