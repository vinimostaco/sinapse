export type RegionName = "generated" | "user" | "proposed";

function regionRegex(name: RegionName): RegExp {
  return new RegExp(`<!-- sinapse:${name}:start -->\\n([\\s\\S]*?)\\n<!-- sinapse:${name}:end -->`);
}

export function extractRegion(body: string, name: RegionName): string | null {
  const match = body.match(regionRegex(name));
  return match ? match[1] : null;
}

export function wrapRegion(name: RegionName, content: string): string {
  return `<!-- sinapse:${name}:start -->\n${content.trim()}\n<!-- sinapse:${name}:end -->`;
}
