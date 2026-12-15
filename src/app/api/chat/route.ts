import { chat, errorResponse } from "@/lib/providers";

export async function POST(request: Request) {
  try {
    const { apiKey, provider, model, message } = await request.json();
    if (![provider, model, message].every((v) => v && typeof v === "string")) {
      return Response.json({ error: "Missing required fields" }, { status: 400 });
    }
    return Response.json({ response: await chat(provider, apiKey, model, message) });
  } catch (error) {
    return errorResponse(error);
  }
}
