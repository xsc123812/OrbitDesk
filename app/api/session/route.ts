import {NextResponse} from "next/server";

export function POST(request:Request){
  const token=process.env.ORBIT_SESSION;
  if(!token || request.headers.get("authorization")!=="Bearer "+token) return new Response(null,{status:401});
  const res=NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
  res.cookies.set("orbit-session",token,{httpOnly:true,sameSite:"strict",path:"/api"});
  return res;
}
