import { Fragment, memo, useMemo, type ReactNode } from "react";

import { parseWhatsapp, type WaNode } from "@/lib/whatsapp-format";

function nodes(list: WaNode[]): ReactNode {
  return list.map((n, i) => {
    switch (n.type) {
      case "text":
        return <Fragment key={i}>{n.text}</Fragment>;
      case "bold":
        return <strong key={i} className="font-bold">{nodes(n.children)}</strong>;
      case "italic":
        return <em key={i}>{nodes(n.children)}</em>;
      case "strike":
        return <s key={i}>{nodes(n.children)}</s>;
      case "code":
        return (
          <code key={i} className="rounded bg-ink/10 px-1 py-px font-mono text-[0.85em]">
            {n.text}
          </code>
        );
      case "link":
        return (
          <a
            key={i}
            href={n.href}
            target="_blank"
            rel="noopener noreferrer"
            // En la burbuja, tocar el enlace lo abre: no debe además abrir el menú ni señalar el mensaje.
            onClick={(e) => e.stopPropagation()}
            className="text-clapi-ink underline decoration-clapi-ink/40 underline-offset-2 can-hover:hover:decoration-clapi-ink"
          >
            {n.text}
          </a>
        );
    }
  });
}

/**
 * Un mensaje con el formato de WhatsApp: negritas, cursivas, tachado, código,
 * listas, citas y enlaces que se pueden tocar. Respeta los saltos de línea
 * (el contenedor debe llevar `whitespace-pre-wrap`).
 * `links={false}` para donde el texto ya va dentro de un botón o un enlace.
 */
export const WhatsappText = memo(function WhatsappText({ text, links = true }: { text: string; links?: boolean }) {
  const lines = useMemo(() => parseWhatsapp(text, links), [text, links]);
  return (
    <>
      {lines.map((line, i) => {
        const isBlock = line.kind === "quote" || line.kind === "block";
        const prevBlock = i > 0 && (lines[i - 1].kind === "quote" || lines[i - 1].kind === "block");
        // Una línea de bloque ya corta por sí sola: el salto de línea de al lado sobraría.
        const sep = i > 0 && !isBlock && !prevBlock ? "\n" : "";
        switch (line.kind) {
          case "quote":
            return (
              <span key={i} className="my-0.5 block rounded-r-md border-l-4 border-clapi/60 bg-ink/5 px-2 py-1">
                {nodes(line.children)}
              </span>
            );
          case "block":
            return (
              <code key={i} className="my-0.5 block whitespace-pre-wrap rounded-md bg-ink/10 px-2 py-1 font-mono text-[0.85em]">
                {line.text}
              </code>
            );
          case "item":
            return (
              <Fragment key={i}>
                {sep}
                <span className="mr-1.5 inline-block min-w-[0.6rem] text-center">{line.marker}</span>
                {nodes(line.children)}
              </Fragment>
            );
          default:
            return (
              <Fragment key={i}>
                {sep}
                {nodes(line.children)}
              </Fragment>
            );
        }
      })}
    </>
  );
});
