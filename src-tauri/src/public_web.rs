use std::{collections::{HashMap, HashSet}, net::{IpAddr, SocketAddr, ToSocketAddrs}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::Duration};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Url};
use serde::Serialize;
use tauri::{State, WebviewWindow};
use crate::workspace::{main_window, Result};

#[derive(Default)]
pub struct WebRuntime { jobs: Mutex<HashMap<String, Arc<AtomicBool>>>, cancelled: Mutex<HashSet<String>> }
impl WebRuntime {
    #[cfg(windows)]
    pub fn cancel_all(&self) -> Result<()> {
        for cancel in self.jobs.lock().map_err(|e| e.to_string())?.values() {
            cancel.store(true, Ordering::Relaxed);
        }
        Ok(())
    }
    pub fn is_idle(&self) -> Result<bool> { Ok(self.jobs.lock().map_err(|e| e.to_string())?.is_empty()) }
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct PublicResponse { url:String, mime:String, body_base64:String }

fn public_ip(ip:IpAddr)->bool {
    match ip {
        IpAddr::V4(v)=>{let [a,b,c,_]=v.octets(); !(v.is_private()||v.is_loopback()||v.is_link_local()||v.is_multicast()||v.is_unspecified()||v.is_broadcast()||a==0||a>=224||a==100&&(64..=127).contains(&b)||a==192&&b==0||a==192&&b==168||a==198&&(b==18||b==19)||a==192&&b==0&&c==2||a==198&&b==51||a==203&&b==0&&c==113)}
        IpAddr::V6(v)=>{let s=v.segments(); if let Some(v4)=v.to_ipv4_mapped(){return public_ip(IpAddr::V4(v4));} !v.is_loopback()&&!v.is_unspecified()&&(s[0]&0xe000)==0x2000&&s[0]!=0x2002&&!(s[0]==0x2001&&(s[1]==0||s[1]==0x0db8||s[1]<0x0200))}
    }
}
fn public_url(value:&str)->Result<Url> {
    if value.len()>8192{return Err("URL слишком длинный".into());}
    let url=Url::parse(value).map_err(|_|"Некорректный URL")?;
    if !["http","https"].contains(&url.scheme())||!url.username().is_empty()||url.password().is_some()||!matches!(url.port_or_known_default(),Some(80|443)){return Err("Разрешены только публичные HTTP/HTTPS адреса на портах 80/443".into());}
    let host=url.host_str().ok_or("В URL отсутствует сервер")?.trim_matches(['[',']']).to_lowercase();
    if host=="localhost"||!host.contains('.')&&!host.contains(':')||host.ends_with(".localhost")||host.ends_with(".local")||host.ends_with(".internal")||host.ends_with(".home")||host.ends_with(".lan"){return Err("Локальные адреса запрещены для веб-чтения".into());}
    if let Ok(ip)=host.parse::<IpAddr>(){if !public_ip(ip){return Err("Непубличный IP-адрес запрещён".into());}}
    Ok(url)
}
async fn fetch(url:String,kind:String,cancel:Arc<AtomicBool>)->Result<PublicResponse>{
    let mut current=public_url(&url)?;
    let max=match kind.as_str(){"image"=>3*1024*1024,"document"=>8*1024*1024,_=>2*1024*1024};
    for _ in 0..6 {
        if cancel.load(Ordering::Relaxed){return Err("Запрос отменён".into());}
        let host=current.host_str().ok_or("Отсутствует сервер")?.trim_matches(['[',']']).to_string();
        let dns_host=host.clone();let port=current.port_or_known_default().unwrap();
        let addresses=tauri::async_runtime::spawn_blocking(move||(dns_host.as_str(),port).to_socket_addrs().map(|iter|iter.collect::<Vec<SocketAddr>>())).await.map_err(|e|e.to_string())?.map_err(|e|format!("DNS: {e}"))?;
        if addresses.is_empty()||addresses.iter().any(|address|!public_ip(address.ip())){return Err("DNS указывает на запрещённый или локальный адрес".into());}
        // Pin the validated DNS answer. Redirects are validated and resolved anew;
        // no system proxy, cookies, credentials or automatic redirect can bypass it.
        let client=reqwest::Client::builder().no_proxy().redirect(Policy::none()).connect_timeout(Duration::from_secs(5)).timeout(Duration::from_secs(15)).user_agent("DabsteB/0.1 public-reader").resolve_to_addrs(&host,&addresses).build().map_err(|e|e.to_string())?;
        let mut response=client.get(current.clone()).send().await.map_err(|e|e.to_string())?;
        if response.status().is_redirection(){let next=response.headers().get("location").and_then(|v|v.to_str().ok()).ok_or("Перенаправление без Location")?;current=public_url(current.join(next).map_err(|e|e.to_string())?.as_str())?;continue;}
        if !response.status().is_success(){return Err(format!("HTTP {}. Страница недоступна; обход ограничений не выполняется",response.status().as_u16()));}
        let mime=response.headers().get("content-type").and_then(|v|v.to_str().ok()).unwrap_or("application/octet-stream").split(';').next().unwrap().trim().to_lowercase();
        let valid=if kind=="image"{["image/jpeg","image/png","image/webp","image/gif","image/avif","image/x-icon","image/vnd.microsoft.icon"].contains(&mime.as_str())}else{mime.starts_with("text/")||["application/xhtml+xml","application/json","application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].contains(&mime.as_str())};
        if !valid{return Err(format!("Неподдерживаемый тип содержимого: {mime}"));}
        if response.content_length().unwrap_or(0)>max as u64{return Err("Документ превышает лимит загрузки".into());}
        let mut bytes=Vec::new();
        while let Some(chunk)=response.chunk().await.map_err(|e|e.to_string())?{if cancel.load(Ordering::Relaxed){return Err("Запрос отменён".into());}if bytes.len()+chunk.len()>max{return Err("Превышен лимит загружаемых данных".into());}bytes.extend_from_slice(&chunk);}
        if kind=="image" {
            let valid_magic=bytes.starts_with(&[0xff,0xd8,0xff])||bytes.starts_with(&[0,0,1,0])||bytes.starts_with(b"\x89PNG\r\n\x1a\n")||bytes.starts_with(b"GIF87a")||bytes.starts_with(b"GIF89a")||bytes.len()>12&&(&bytes[0..4]==b"RIFF"&&&bytes[8..12]==b"WEBP"||&bytes[4..8]==b"ftyp"&&(&bytes[8..12]==b"avif"||&bytes[8..12]==b"avis"));
            if !valid_magic{return Err("Содержимое не является поддерживаемым изображением".into());}
        }
        return Ok(PublicResponse{url:current.to_string(),mime,body_base64:STANDARD.encode(bytes)});
    }
    Err("Слишком много перенаправлений".into())
}
#[tauri::command]
pub async fn web_fetch_public(window:WebviewWindow,state:State<'_,WebRuntime>,shutdown:State<'_,crate::shutdown::Shutdown>,id:String,url:String,kind:String)->Result<PublicResponse>{
    main_window(&window)?;
    if id.len()>100||id.is_empty(){return Err("Некорректный ID запроса".into());}
    let cancel=Arc::new(AtomicBool::new(false));
    {let mut jobs=state.jobs.lock().map_err(|e|e.to_string())?;shutdown.check_running()?;if jobs.len()>=8{return Err("Слишком много одновременных загрузок".into());}jobs.insert(id.clone(),cancel.clone());}
    if state.cancelled.lock().map_err(|e|e.to_string())?.remove(&id){cancel.store(true,Ordering::Relaxed);}
    let cancellation=async{while !cancel.load(Ordering::Relaxed){tokio::time::sleep(Duration::from_millis(50)).await;}};
    let result=tokio::select!{result=fetch(url,kind,cancel.clone())=>result,_=cancellation=>Err("Запрос отменён".into()),_=tokio::time::sleep(Duration::from_secs(25))=>Err("Превышено время загрузки страницы".into())};
    state.jobs.lock().map_err(|e|e.to_string())?.remove(&id);Ok(result?)
}
#[tauri::command]
pub fn web_cancel(window:WebviewWindow,state:State<'_,WebRuntime>,id:String)->Result<()> {
    main_window(&window)?;if id.len()>100{return Err("Некорректный ID".into());}
    if let Some(cancel)=state.jobs.lock().map_err(|e|e.to_string())?.get(&id){cancel.store(true,Ordering::Relaxed);}else{let mut pending=state.cancelled.lock().map_err(|e|e.to_string())?;if pending.len()<64{pending.insert(id);}}
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    // Opt-in integration transport: the JS research test uses the exact native
    // DNS-pinned reader, rather than treating unavailable Tauri IPC as a site error.
    #[test]
    #[ignore = "requires explicit public URL and an output path from the live test harness"]
    fn live_public_reader() {
        let url=std::env::var("DABSTEB_READER_URL").expect("explicit public URL");
        let output=std::env::var("DABSTEB_READER_OUTPUT").expect("explicit test output path");
        let result=tauri::async_runtime::block_on(async {tokio::time::timeout(Duration::from_secs(22),fetch(url,"document".into(),Arc::new(AtomicBool::new(false)))).await.map_err(|_|"Native reader timed out".to_string()).and_then(|value|value)});
        let value=match result {Ok(document)=>serde_json::to_value(document).unwrap(),Err(error)=>serde_json::json!({"error":error})};
        std::fs::write(output,serde_json::to_vec(&value).unwrap()).expect("write live test receipt");
    }
    #[test] fn rejects_local_and_special_addresses(){for ip in ["127.0.0.1","10.0.0.1","172.16.0.1","192.168.1.1","169.254.169.254","100.64.0.1","0.0.0.0","224.0.0.1","::1","::ffff:127.0.0.1","fc00::1","fe80::1","2001:db8::1","2002:7f00:1::"]{assert!(!public_ip(ip.parse().unwrap()),"{ip}");}}
    #[test] fn accepts_public_addresses(){for ip in ["1.1.1.1","8.8.8.8","2606:4700:4700::1111"]{assert!(public_ip(ip.parse().unwrap()));}}
    #[test] fn validates_every_redirect_target(){for url in ["file:///secret","http://localhost/","http://127.1/","http://2130706433/","http://[::1]/","https://user:pass@example.com/","https://example.com:8443/","http://metadata.internal/"]{assert!(public_url(url).is_err(),"{url}");}assert!(public_url("https://example.com/article").is_ok());}
}
