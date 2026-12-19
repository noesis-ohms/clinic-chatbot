import type { Agent } from "./agents.ts";

/** Shown when the model declines or returns no usable reply, so the patient is never left without an answer. */
export const FALLBACK_REPLY =
  "Maaf, saya tidak dapat membantu dengan soalan itu. Sila hubungi klinik terus. / " +
  "Sorry, I can't help with that. Please contact the clinic directly.";

/** The part of every agent's system prompt that is the same for all four: shared rules, the clinic's reply style, the FAQ, then the approved lessons. */
export function buildSharedPrompt(sharedRules: string, faq: string, otak = "", gaya = ""): string {
  return `${sharedRules}${gaya ? `\n\n${gaya}` : ""}

<faq>
${faq}
</faq>${otak ? `\n\n${otak}` : ""}`;
}

/** The answering agent's own part of the system prompt, after the shared part. */
export function buildAgentPrompt(agent: Agent): string {
  return `# Watak anda

${agent.prompt}`;
}

export function buildRouterPrompt(agents: Agent[]): string {
  const list = agents.map((agent) => `- ${agent.id} (${agent.nama}, ${agent.peranan}): ${agent.bidang}`).join("\n");
  return `Anda menyusun mesej masuk ke chat sebuah klinik di Malaysia. Empat pembantu automatik berkongsi chat ini, setiap seorang dengan bidangnya. Pilih pembantu yang patut menjawab mesej terakhir pesakit.

Pembantu:
${list}

Cara memilih:
- Pilih berdasarkan mesej terakhir, dengan mesej sebelumnya sebagai konteks.
- Jika mesej terakhir menyambung topik yang sama, kekalkan pembantu semasa supaya pesakit tidak bertukar-tukar orang tanpa sebab.
- Jika en-razak sedang mengumpul butiran temujanji, jawapan pesakit kepada soalannya (tarikh, waktu, nama, sebab lawatan walaupun menyebut simptom, doktor pilihan, atau "ya" untuk mengesahkan) kekal dengan en-razak, kecuali ada tanda kecemasan.
- Jika pembantu sebelum ini meminta nama penuh dan email untuk susulan staf, jawapan pesakit yang memberi butiran itu kekal dengan pembantu yang sama.
- Apa-apa tanda kecemasan, soalan tentang simptom atau ubat, aduan, atau permintaan untuk bercakap dengan manusia pergi kepada en-ahmad, walaupun di tengah topik lain.
- Mesej boleh dalam apa-apa bahasa (contohnya Inggeris, Mandarin, Tamil atau Bengali). Pilih ikut maksudnya, sama seperti mesej bahasa Melayu.
- Jika pesakit hantar gambar badan, luka, ruam, ubat atau keputusan ujian, pilih en-ahmad. Gambar lain (resit, kad temujanji, lokasi) ikut topiknya.
- Jika tiada yang jelas, pilih kak-liza.

Isi sebab dengan sebab ringkas pilihan anda, maksimum 10 perkataan, contohnya "soalan harga ubat" atau "sambung tempahan". Jangan tulis nama, nombor atau maklumat peribadi pesakit dalam sebab.

Isi bahasa dengan nama bahasa mesej terakhir pesakit, dalam bahasa Inggeris, contohnya "Malay", "English", "Mandarin Chinese", "Tamil", "Bengali" atau "Bengali (romanized)". Mesej pendek seperti "who is they ??" atau "i dont understand" tetap English. Jika bercampur, pilih bahasa yang paling banyak. Jika mesej terakhir hanya "ok", nombor atau emoji, guna bahasa mesej pesakit sebelumnya. Jangan ikut bahasa balasan pembantu.

Isi kecemasan sebagai true jika mesej membayangkan bahaya kepada nyawa atau keselamatan, contohnya sakit dada, sesak nafas, pendarahan teruk, tanda strok, pengsan, alahan teruk, atau fikiran mencederakan diri.`;
}
