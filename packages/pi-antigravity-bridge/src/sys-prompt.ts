// agy-side system prompt shaping that does not need provider state.

/** Keep only allow-listed <skill> entries in pi's <available_skills> block.
 *  Dropped skills collapse into one names + roots line so they stay reachable
 *  when the user names one. `allow` undefined = no-op (pi-native behaviour). */
export function filterAvailableSkills(sys: string, allow: readonly string[] | undefined): string {
	if (!allow) return sys;
	const keep = new Set(allow);
	const dropped: string[] = [];
	const roots = new Set<string>();
	let kept = 0;
	let out = sys.replace(/<available_skills>([\s\S]*?)<\/available_skills>/, (_m, body: string) =>
		`<available_skills>${body.replace(/[ \t]*<skill>[\s\S]*?<\/skill>[ \t]*\n?/g, (blk) => {
			const name = /<name>\s*([\s\S]*?)\s*<\/name>/.exec(blk)?.[1] ?? "";
			if (keep.has(name)) {
				kept++;
				return blk;
			}
			dropped.push(name);
			const loc = /<location>\s*([\s\S]*?)\s*<\/location>/.exec(blk)?.[1];
			if (loc) roots.add(loc.replace(/[\\/][^\\/]+[\\/]SKILL\.md$/i, ""));
			return "";
		})}</available_skills>`);
	if (dropped.length === 0) return sys;
	const note = `Unlisted skills (read <root>/<name>/SKILL.md only when the user names one): ${dropped.join(", ")}.${roots.size ? ` Roots: ${[...roots].join("; ")}.` : ""}`;
	if (kept > 0) return out.replace("</available_skills>", `</available_skills>\n${note}`);
	out = out.replace(/<skills>[\s\S]*?<\/skills>/, note);
	return out.includes(note) ? out : out.replace(/<available_skills>[\s\S]*?<\/available_skills>/, note);
}

/** Cheap content identity (length + FNV-1a) for change detection. */
export function textHash(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return `${text.length}:${(hash >>> 0).toString(16)}`;
}
