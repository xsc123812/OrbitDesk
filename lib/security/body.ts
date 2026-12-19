import {z} from "zod";

export async function readBytes(request:Request,max:number){
  const reader=request.body?.getReader();
  if(!reader) return null;
  let total=0;
  const chunks:Uint8Array[]=[];
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done) break;
      total+=value.byteLength;
      if(total>max){await reader.cancel();return null}
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }catch{return null}
}
export async function bodyOf<T>(request:Request,schema:z.ZodType<T>){
  try{
    const bytes=await readBytes(request,256*1024);
    if(!bytes) return null;
    return schema.safeParse(JSON.parse(bytes.toString("utf8"))).data??null;
  }catch{return null}
}
export const badBody=()=>Response.json({error:"请求字段、类型或长度不符合要求。"},{status:400});
const id=z.string().min(1).max(128);
const workspacePath=z.string().trim().min(1).max(4096);
export const createRoom=z.object({mode:z.enum(["single","group"]).optional(),workspacePath}).strict();
export const editRoom=z.object({title:z.string().trim().min(1).max(160).optional(),archived:z.boolean().optional(),workspacePath:workspacePath.optional()}).strict().refine(v=>Object.keys(v).length>0);
export const messageBody=z.object({
  conversationId:id,content:z.string().max(48000).optional(),skillSlug:id.optional(),
  attachments:z.array(z.object({path:workspacePath,fileName:z.string().max(512),size:z.number().int().nonnegative(),mimeType:z.string().max(150)}).strict()).max(8).optional()
}).strict();
const taskText=z.string().refine(text=>Array.from(text).length<=120);
export const boardBody=z.object({group:id,action:z.enum(["add","assign","remove","dispatch"]),title:taskText.optional(),owner:id.optional(),id:id.optional(),dependencies:z.array(id).max(24).optional()}).strict();
export const teamBody=z.object({group:id,action:z.enum(["start","stop"]),goal:taskText.optional(),owner:id.optional(),id:id.optional(),mode:z.enum(['delegate','relay']).optional(),limit:z.number().int().min(2).max(16).optional()}).strict();

export const providerBody=z.object({name:z.string().max(100).optional(),protocol:z.enum(["anthropic","openai_compatible"]).optional(),baseUrl:z.string().max(2048).optional(),defaultModel:z.string().max(160).optional(),apiKey:z.string().max(8192).optional(),enabled:z.boolean().optional()}).strict();
export const decision=z.discriminatedUnion("kind",[z.object({kind:z.literal("approval"),approved:z.boolean()}).strict(),z.object({kind:z.literal("choice"),selectedOptionIds:z.array(id).max(64),customText:z.string().max(8000).optional()}).strict()]);

export const stopRoom=z.object({conversationAgentId:id.optional()}).strict();
export const terminalBody=z.object({conversationId:id}).strict();
export const selectFiles=z.object({imageOnly:z.boolean().optional()}).strict();
export const plannerSettings=z.object({plannerProviderId:id.nullable()}).strict();
export const creatorInstruction=z.object({instruction:z.string().max(8000).optional()}).strict();
