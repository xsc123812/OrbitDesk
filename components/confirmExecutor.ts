export async function saveWithConfirmation(url:string,init:RequestInit) {
  const first=await fetch(url,init);
  if(first.status!==428) return first;
  const {challenge}=await first.clone().json();
  if(!challenge || !window.confirm("该助手可申请执行命令和修改文件。确认保存执行档位？运行时仍需通过权限检查。")) return first;
  const headers=new Headers(init.headers);
  headers.set("x-orbit-confirm",challenge);
  return fetch(url,{...init,headers});
}
