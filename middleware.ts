import {NextRequest, NextResponse} from "next/server";

export function middleware(req:NextRequest){
  const host=req.headers.get("host")??"";
  const origin=req.headers.get("origin");
  const site=req.headers.get("sec-fetch-site");
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
      (origin && origin!=="http://"+host) || (site && !["same-origin","none"].includes(site))) {
    return new NextResponse("Local access only",{status:403});
  }
  return NextResponse.next();
}
export const config={matcher:"/api/:path*"};
