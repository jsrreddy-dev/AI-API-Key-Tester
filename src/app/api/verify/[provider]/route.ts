import { errorResponse, verifyKey } from "@/lib/providers";

export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await params;
    const { apiKey } = await request.json();
    return Response.json(await verifyKey(provider, apiKey));
  } catch (error) {
    return errorResponse(error);
  }
}
