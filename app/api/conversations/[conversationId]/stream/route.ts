import {getConversation} from "@/lib/conversations/service";
import { subscribeToConversation } from "@/lib/conversations/stream-bus";
import { listConversationInteractions } from "@/lib/interactions/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ conversationId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { conversationId } = await context.params;
  try {getConversation(conversationId)} catch {return new Response(null,{status:404})}
  const pending=listConversationInteractions(conversationId,"pending");
  const encoder = new TextEncoder();
  let cleanup: (() => void) | undefined;

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));} catch {cleanup?.()}
      };

      const unsubscribe = subscribeToConversation(conversationId, (event) => {
        send(event.type, event);
      });

      const heartbeat = setInterval(() => {
        send("ping", {});
      }, 15000);

      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
        request.signal.removeEventListener("abort",cleanup!);
        try{controller.close()}catch{}
      };
      if(request.signal.aborted) return cleanup();
      request.signal.addEventListener("abort",cleanup,{once:true});
      send("connected",{ok:true});
      for(const interaction of pending) send("interaction_requested",{type:"interaction_requested",interaction});
    },
    cancel() {
      cleanup?.();
    }
  });

  return new Response(stream, {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream"
    }
  });
}
