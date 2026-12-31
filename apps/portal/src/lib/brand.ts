/**
 * Marca mixta: el producto va en la paleta de CLAPI (azul noche, violeta,
 * lavanda y amarillo) y el cliente pone su nombre y su insignia en el cascarón.
 *
 * Para otro cliente no se toca código: se cambian las variables
 * NEXT_PUBLIC_CLIENT_* al construir la imagen y se redespliega. `NEXT_PUBLIC_` porque las
 * lee el navegador.
 */
export const BRAND = {
  platform: {
    name: "CLAPI",
    product: "Dispatch",
  },
  client: {
    name: process.env.NEXT_PUBLIC_CLIENT_NAME || "Express Cali",
    initials: process.env.NEXT_PUBLIC_CLIENT_INITIALS || "EC",
    /** El rojo del logo de Express Cali, para su insignia y el perfil de sus domiciliarios. Cualquier color que se lea con texto blanco. */
    primary: process.env.NEXT_PUBLIC_CLIENT_COLOR || "#E81717",
    /** Su logo, servido desde `public/`. Vacío: la insignia con las iniciales. */
    logo: process.env.NEXT_PUBLIC_CLIENT_LOGO ?? "/brand/express-cali.png",
  },
};
