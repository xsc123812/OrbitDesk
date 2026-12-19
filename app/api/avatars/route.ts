import sharp from "sharp";
import {createHash} from "node:crypto";
import {avatarDB,avatarResponse} from "@/lib/agents/avatars";
import {readBytes} from "@/lib/security/body";

export function GET(req:Request){
  return avatarResponse(new URL(req.url).searchParams.get("id")??"");
}
export async function POST(req:Request){
  const bytes=await readBytes(req,1048576);
  const invalid=()=>Response.json({error:"请选择 1 MB 以内的 PNG、JPEG、WebP 或 GIF 图片。"}, {status:400});
  if(!bytes || !/^(89504e470d0a1a0a|ffd8ff|47494638(?:37|39)61|52494646.{8}57454250)/.test(bytes.subarray(0,12).toString("hex")))return invalid();
  try {
    const image=sharp(bytes,{limitInputPixels:16000000,failOn:"warning"});
    const meta=await image.metadata();
    if(!["png","jpeg","gif","webp"].includes(meta.format??"") || !meta.width || !meta.height || Math.max(meta.width,meta.height)>4096) return invalid();
    const png=await image.rotate().resize(256,256,{fit:"cover"}).png().toBuffer();
    const id=createHash("sha256").update(png).digest("hex");
    avatarDB().prepare("INSERT OR IGNORE INTO orbit_avatars(id,image) VALUES(?,?)").run(id,png);
    return Response.json({id});
  }catch{return invalid()}
}
