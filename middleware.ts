import {NextRequest, NextResponse} from "next/server";

export function middleware(req:NextRequest){
  const host=req.headers.get("host")??"";
  const origin=req.headers.get("origin");
  const site=req.headers.get("sec-fetch-site");
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
      (origin && origin!=="http://"+host) || (site && !["same-origin","none"].includes(site))) {
    return new NextResponse("Local access only",{status:403});
  }
  const token=process.env.ORBIT_SESSION;
  if(!token || (req.cookies.get("orbit-session")?.value!==token && req.headers.get("authorization")!=="Bearer "+token)) {
    return NextResponse.json({error:"请通过 OrbitDesk 启动器登录。"}, {status:401});
  }
  return NextResponse.next();
}
export const config={matcher:"/api/:path*"};
