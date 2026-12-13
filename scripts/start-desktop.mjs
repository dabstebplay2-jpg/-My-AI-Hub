import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,createWriteStream,readFileSync,writeFileSync} from 'node:fs';
import {acquireLauncherLock} from './launcher-lock.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const logDir=path.join(process.env.LOCALAPPDATA||root,'DabsteB','logs');mkdirSync(logDir,{recursive:true});
const lockPath=path.join(logDir,'launcher.pid');
const release=path.join(root,'src-tauri','target','release','DabsteB.exe');
const debug=path.join(root,'src-tauri','target','debug','ai-hub.exe');
function supportsActivation(file){
  return existsSync(file) && readFileSync(file).includes(Buffer.from('--activate-only'));
}

async function activateExisting(){
  const retryUntil=Date.now()+15000;
  do {
    const executable=[release,debug,path.join(path.dirname(debug),'DabsteB.exe')].find(supportsActivation);
    if(executable){
      const code=await new Promise((resolve,reject)=>{
        const child=spawn(executable,['--activate-only'],{cwd:root,windowsHide:true,stdio:'ignore'});
        child.once('error',reject);
        child.once('exit',resolve);
      });
      if(code===0){process.stdout.write('DabsteB window activated.\n');return;}
      if(code!==3)throw new Error(`Window activation failed (${code})`);
    }
    await delay(350);
  }while(Date.now()<retryUntil);
  process.stdout.write('DabsteB is still starting or closing. No second instance was started.\n');
}

let releaseLock;
try {
 releaseLock=await acquireLauncherLock(lockPath);
 if(!releaseLock){await activateExisting();process.exit(0);}
} catch(error) {process.stderr.write('Checking launcher lock: '+error.message+'\n');process.exit(1);}
const logPath=path.join(logDir,'launcher.log'),log=createWriteStream(logPath,{flags:'w'});
const env={...process.env,PATH:path.join(process.env.USERPROFILE||'','.cargo','bin')+';'+(process.env.PATH||'')};
function print(text){process.stdout.write(text+'\n');log.write(text+'\n');}
function run(file,args,timeout=0){return new Promise(resolve=>{let output='';const child=spawn(file,args,{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let timer;if(timeout)timer=setTimeout(()=>child.kill(),timeout);for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{const text=data.toString();output+=text;process.stdout.write(text);log.write(text);});child.on('error',error=>print(error.message));child.on('close',code=>{clearTimeout(timer);resolve({code,output});});});}
async function prepareSearch(){
 const info=await run('docker.exe',['info','--format','{{.ServerVersion}}'],5000);
 if(info.code!==0){print('Starting Docker Desktop. Local search is optional for app startup.');await run('docker.exe',['desktop','start'],15000);}
 const inspect=await run('docker.exe',['container','inspect','--format','{{.Name}}','searxng'],5000);
 await run('docker.exe',inspect.code===0?['start','searxng']:['compose','up','-d','searxng'],15000);
}
async function main(){
 print('DabsteB (DB AI) launcher');print('Project: '+root);print('Log: '+logPath);
 if(supportsActivation(release)){const search=prepareSearch().catch(error=>print('Search: '+error.message));const result=await run(release,[]);await search;return result.code??1;}
 if(existsSync(release))print('The existing release predates native window activation. Starting the current source in development mode.');
 print('Starting Tauri development mode. Keep this window open.');
 if(!existsSync(path.join(root,'node_modules','@tauri-apps','cli'))){print('Run npm install in the project folder first.');return 1;}
 if((await run('cargo.exe',['--version'],5000)).code!==0){print('Rust/Cargo is missing. Read the startup guide.');return 1;}
 const args=['dev'];
 try{const response=await fetch('http://localhost:5173',{signal:AbortSignal.timeout(1000)});const html=await response.text();if(!html.includes('DabsteB')){print('Port 5173 is occupied by another app. Stop that service first.');return 1;}const config=path.join(logDir,'reuse-vite.json');writeFileSync(config,JSON.stringify({build:{beforeDevCommand:''}}));args.push('--config',config);print('Reusing the existing DabsteB Vite server.');}catch{}
 const search=prepareSearch().catch(error=>print('Search: '+error.message));
 const result=await run(process.execPath,[path.join(root,'node_modules','@tauri-apps','cli','tauri.js'),...args]);await search;
 if(result.code!==0)print('Startup failed. See the error above and launcher.log. Windows security policies are not bypassed.');
 return result.code??1;
}
try{process.exitCode=await main();}catch(error){print(error.stack||String(error));process.exitCode=1;}finally{print('Launcher finished. Log: '+logPath);log.end();await releaseLock();}
