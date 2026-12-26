// Path patterns, gitignore-style, on forward-slash relative paths.
//
//   .env           no slash: a file or directory with that name at any depth
//   data/          trailing slash: that directory (at any depth when it has no other slash) and everything below
//   config/*.yml   a slash inside: anchored to the base
//   **             any number of directories; *  anything but a slash; ?  one character but a slash

const cache = new Map<string, RegExp>()

function compile(pattern: string): RegExp {
  const hit = cache.get(pattern)
  if (hit) return hit
  const trimmed = pattern.trim().replaceAll("\\", "/")
  const directory = trimmed.endsWith("/")
  const pat = directory ? trimmed.replaceAll(/^\/+|\/+$/g, "") : trimmed.replace(/^\/+/, "")
  const anchored = pat.includes("/") || trimmed.startsWith("/")
  let body = ""
  for (let i = 0; i < pat.length;) {
    if (pat.startsWith("**/", i)) {
      body += "(?:.*/)?"
      i += 3
    } else if (pat.startsWith("**", i)) {
      body += ".*"
      i += 2
    } else if (pat[i] === "*") {
      body += "[^/]*"
      i += 1
    } else if (pat[i] === "?") {
      body += "[^/]"
      i += 1
    } else {
      body += (pat[i] ?? "").replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")
      i += 1
    }
  }
  const prefix = anchored ? "" : "(?:.*/)?"
  const suffix = directory || !pat.endsWith("**") ? "(?:/.*)?" : ""
  const re = new RegExp(`^${prefix}${body}${suffix}$`)
  cache.set(pattern, re)
  return re
}

/** True if the forward-slash relative path matches the pattern, or lies inside what it matches. */
export function match(pattern: string, relpath: string): boolean {
  let rel = relpath.replaceAll("\\", "/")
  while (rel.startsWith("./")) rel = rel.slice(2)
  if (rel === ".") rel = ""
  return compile(pattern).test(rel)
}

export function matchAny(patterns: readonly string[], relpath: string): boolean {
  return patterns.some((p) => match(p, relpath))
}
