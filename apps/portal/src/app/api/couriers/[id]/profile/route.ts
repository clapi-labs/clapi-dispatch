import { getCourierProfile } from "@/db/queries/couriers";

export const dynamic = "force-dynamic";

/** El GPS y la activación de «Ver más» en Flota. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return Response.json(await getCourierProfile(Number(id)));
}
