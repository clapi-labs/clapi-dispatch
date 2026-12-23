#!/usr/bin/env bash
# Manda un mismo aviso por WhatsApp a todos los restaurantes activos.
#
# Sin --enviar no manda nada: solo muestra a quién le llegaría. WhatsApp solo
# entrega texto libre a quien escribió en las últimas 24 horas; a los demás no
# se les intenta y salen listados para avisarles por otro medio.
#
#   ./enviar-aviso.sh aviso.txt            # revisar
#   ./enviar-aviso.sh aviso.txt --enviar   # mandar
set -euo pipefail

file="${1:?Falta el archivo con el mensaje}"
mode="${2:-}"
text="$(tr -d '\r' < "$file")"
[ -n "$text" ] || { echo "El mensaje está vacío" >&2; exit 1; }

sql() { docker exec -i dispatch-postgres-1 psql -U dispatch -d dispatch -v ON_ERROR_STOP=1 -qtA -F $'\t' "$@"; }

# nombre, teléfono, conversación, t si la ventana de 24 h sigue abierta
rows="$(sql <<'SQL'
select r.name, r.phone, coalesce(c.id::text, '-'),
       coalesce(c.last_inbound_at > now() - interval '23 hours 55 minutes', false)
from restaurants r
left join conversations c on c.phone = r.phone
where r.active and coalesce(r.phone, '') <> ''
order by r.name;
SQL
)"

echo "Con la ventana abierta:"
awk -F'\t' '$4 == "t" { print "  " $1 "  " $2; n++ } END { print "  total: " n+0 }' <<< "$rows"
echo "Sin la ventana abierta (NO les llega):"
awk -F'\t' '$4 != "t" { print "  " $1 "  " $2; n++ } END { print "  total: " n+0 }' <<< "$rows"
echo "Activos sin teléfono: $(sql <<< "select count(*) from restaurants where active and coalesce(phone, '') = '';")"

[ "$mode" = "--enviar" ] || { echo; echo "Revisión: no se envió nada."; exit 0; }

# Se llama a Meta directo, desde el contenedor del bot (ahí está el token).
# /api/internal/send no sirve: deja cada chat intervenido y el bot deja de contestar.
send_js='
const to = process.env.TO;
const who = /^[A-Z]{2}\./.test(to) ? { recipient_type: "individual", recipient: to } : { to };
fetch(`https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || "v21.0"}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}` },
  body: JSON.stringify({ messaging_product: "whatsapp", ...who, type: "text", text: { body: process.env.BODY } }),
}).then(async (r) => {
  const data = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(data));
  console.log(data.messages[0].id);
}).catch((e) => { console.error(e.message); process.exit(1); });
'

sent=0 failed=0
while IFS=$'\t' read -r name phone conversation open; do
  [ "$open" = "t" ] || continue
  if wamid="$(docker exec -e TO="$phone" -e BODY="$text" dispatch-bot-1 node -e "$send_js" < /dev/null)"; then
    sent=$((sent + 1))
    echo "enviado  $name"
    # Queda en el chat del portal y los acuses de Meta lo encuentran por el wamid.
    sql -v conversation="$conversation" -v body="$text" -v wamid="$wamid" <<'SQL' || echo "  (no quedó en el chat: $name)" >&2
insert into messages (conversation_id, role, text, wa_message_id)
values (:conversation, 'agent', :'body', :'wamid');
SQL
  else
    failed=$((failed + 1))
    echo "FALLÓ    $name  $phone" >&2
  fi
  sleep 1
done <<< "$rows"

echo "Enviados: $sent. Fallidos: $failed."
