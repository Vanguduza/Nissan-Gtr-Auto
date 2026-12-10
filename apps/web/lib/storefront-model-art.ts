/** Existing canonical Nissan customer artwork. Representative family illustration,
 * not a fitment identity or a promise about the selected generation. */
const artwork: Record<string,string> = {
 navara:"nissan_navara_d23.webp", xtrail:"nissan_x_trail_t32.webp",
 note:"nissan_note.webp", march:"nissan_march_micra.webp",
 micra:"nissan_march_micra.webp", serena:"nissan_serena_c26.webp",
 tiida:"nissan_tiida_hatch.webp", juke:"nissan_juke.webp", altima:"nissan_altima.webp",
};
export function modelArtworkFilename(model:string):string|null {
 const name=model.trim().toLowerCase().replace(/^nissan\s+/,"").replace(/[^a-z0-9]/g,"");
 return artwork[name]??null;
}
