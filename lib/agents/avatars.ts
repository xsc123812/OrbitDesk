import {getDb} from "@/lib/db/client";
export const avatarId=/^[a-f0-9]{64}$/;
export function avatarDB(){
  const db=getDb().$client;
  db.exec("CREATE TABLE IF NOT EXISTS orbit_avatars(id TEXT PRIMARY KEY, image BLOB NOT NULL)");
  return db;
}
export function avatarBytes(id:string){
  if(!avatarId.test(id)) return;
  return (avatarDB().prepare("SELECT image FROM orbit_avatars WHERE id=?").get(id) as {image:Buffer}|undefined)?.image;
}
export function avatarResponse(id:string){
  const data=avatarBytes(id);
  if(!data) return new Response(null,{status:404});
  return new Response(new Uint8Array(data),{headers:{
    "Content-Type":"image/png","Content-Disposition":'attachment; filename="avatar.png"',
    "X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox",
    "Cache-Control":"private, no-store"
  }});
}
