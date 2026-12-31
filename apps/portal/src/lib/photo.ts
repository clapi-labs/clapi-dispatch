import { createHash } from "node:crypto";

/** Lo que acepta el servidor como foto: el JPEG pequeño que arman `PhotoButton` y el perfil de la app, o nada para quitarla. */
export function isValidPhoto(photo: unknown): photo is string | null {
  return photo === null || (typeof photo === "string" && photo.startsWith("data:image/jpeg;base64,") && photo.length < 200_000);
}

/** Un enlace a la foto con una huella que cambia si cambia la foto: así el navegador la guarda y no la vuelve a bajar. */
export function versionedPhotoUrl(path: string, photo: string | null): string | null {
  if (!photo) return null;
  return `${path}?v=${createHash("sha1").update(photo).digest("hex").slice(0, 12)}`;
}

/** El enlace a la foto en el portal (`app/api/foto`). */
export function photoUrl(kind: "moto" | "restaurante", id: number, photo: string | null): string | null {
  return versionedPhotoUrl(`/api/foto/${kind}/${id}`, photo);
}

/** La foto guardada (`data:image/…;base64`) como imagen que el navegador guarda; 404 si no hay. */
export function photoResponse(photo: string | null | undefined): Response {
  const match = photo?.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/);
  if (!match) return new Response(null, { status: 404 });
  return new Response(Buffer.from(match[2], "base64"), {
    headers: { "Content-Type": match[1], "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
