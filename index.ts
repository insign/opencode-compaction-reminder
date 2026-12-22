import { Plugin } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

type Policy = { auto?: boolean; buffer?: number | string }
declare const Bun: { JSONC: { parse(text: string): { compaction?: Policy } } }

// V2.6.4 doesn't expose config.get to server plugins. Mirror the local config layers.
async function policy(directory: string) {
  const env = process.env
  const dirs = [directory]
  while (dirname(dirs[0]) !== dirs[0]) dirs.unshift(dirname(dirs[0]))
  const config = (dir: string) => ["opencode.json", "opencode.jsonc"].map(name => join(dir, name))
  const paths = [
    ...config(env.OPENCODE_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")),
    ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
    ...dirs.flatMap(config),
    ...dirs.flatMap(dir => config(join(dir, ".opencode"))),
    ...config("/etc/opencode"),
  ]
  const result: Policy = {}
  for (const path of paths) {
    try {
      Object.assign(result, Bun.JSONC.parse(await readFile(path, "utf8")).compaction)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
  if (env.OPENCODE_CONFIG_CONTENT) Object.assign(result, Bun.JSONC.parse(env.OPENCODE_CONFIG_CONTENT).compaction)
  return result
}

function cached<Args extends string[], T>(load: (...args: Args) => Promise<T>) {
  const entries = new Map<string, { value: T; expires: number }>()
  return async (...args: Args) => {
    const key = JSON.stringify(args)
    const hit = entries.get(key)
    if (hit && hit.expires > Date.now()) return hit.value
    const value = await load(...args)
    if (value === null) return value // Retry failed lookups on the next request.
    const now = Date.now()
    for (const [k, entry] of entries) if (entry.expires <= now) entries.delete(k)
    entries.set(key, { value, expires: now + 30_000 })
    return value
  }
}

const text = (s: string) => Math.round(s.length / 4)
function media(type: string, length: number) {
  const mime = type.toLowerCase()
  if (mime.startsWith("image/")) return 1500
  if (mime === "application/pdf") return 2000
  if (mime.startsWith("video/")) return Math.max(1500, Math.ceil(length / 500))
  if (mime.startsWith("audio/")) return Math.ceil(length / 650)
  return 0
}

export default Plugin.define({
  id: "compaction-reminder",
  async setup(ctx) {
    const option = ctx.options.ratio
    const ratio = typeof option === "number" && option > 0 && option <= 1 ? option : 0.95
    const getDirectory = cached(async (sessionID: string) => {
      let session
      try {
        session = await ctx.session.get({ sessionID })
      } catch {
        return null
      }
      return session.location?.directory ?? ctx.location.directory
    })
    const getPolicy = cached(policy)
    const getLimit = cached(async (directory: string, key: string) => (await ctx.model.list({ location: { directory } })).data
      .find(m => `${m.providerID}/${m.id}` === key)?.limit)
    let warned = false
    await ctx.session.hook("context", async event => {
      try {
        const { sessionID } = event
        const directory = await getDirectory(sessionID) ?? ctx.location.directory
        const { auto, buffer } = await getPolicy(directory)
        if (auto === false) return
        const { providerID, id } = event.model
        const limit = await getLimit(directory, `${providerID}/${id}`)
        if (!limit) return
        const { input, context } = limit
        const window = input && context ? Math.min(input, context) : input || context
        if (!(window > 0)) return
        const reserve = typeof buffer === "string" ? Math.round(window * parseFloat(buffer) / 100) : buffer
        const threshold = window - (reserve !== undefined && reserve < window
          ? reserve : Math.max(Math.floor(window * 0.15), window >= 32000 ? 16000 : 0))

        // Start at the last successful same-provider measurement in the active window.
        const history = await ctx.session.context({ sessionID: event.sessionID })
        let used = 0
        let start = 0
        for (let i = history.length - 1; i >= 0; i--) {
          const m = history[i]
          if (m.type === "compaction" && m.status === "completed") return
          if (m.type !== "assistant" || m.error || !m.tokens || m.model.providerID !== providerID) continue
          const t = m.tokens
          used = t.input + t.output + t.reasoning + t.cache.read + t.cache.write
          if (used <= 0) continue
          start = event.messages.findLastIndex(x => x.role === "assistant" && x.id === m.id) + 1
          break
        }
        // OpenCode estimates unmeasured content per part, including pending tool results.
        if (!start) {
          used = event.system.reduce((sum, s) => sum + text(s.text), 0)
          for (const [name, tool] of Object.entries(event.tools)) {
            used += text(name + tool.description + JSON.stringify(tool.input))
          }
        }
        for (const message of event.messages.slice(start)) {
          for (const part of message.content) {
            switch (part.type) {
              case "effort": break
              case "text": case "reasoning": case "compaction": used += text(part.text ?? ""); break
              case "tool-call": used += text(part.name + (JSON.stringify(part.input) ?? "")); break
              case "media": {
                const s = part.media.source
                used += media(part.media.mediaType, s.type === "base64" ? s.data.length :
                  s.type === "bytes" ? Math.ceil(s.data.byteLength / 3) * 4 : 0)
                break
              }
              case "tool-result": {
                const { type, value } = part.result
                if (type === "content") {
                  for (const v of value) used += v.type === "text" ? text(v.text) : media(v.mime, v.uri.length)
                } else used += text(typeof value === "string" ? value : JSON.stringify(value) ?? "")
              }
            }
          }
        }
        if (used < ratio * threshold) return
        const pct = Math.round(100 * used / threshold)
        const left = Math.max(0, threshold - used)
        const reminder = `<system-reminder>
Context is at ~${pct}% of the auto-compaction threshold (${used} of ${threshold} tokens; ~${left} left). This is an automatic status notice. The user did not write it, and it is not a reason to stop.

What compaction is: between two steps of your turn, OpenCode replaces the older conversation with a summary, and you go on with the same task in the same session. Files, background commands and subagents are not affected. It needs nothing from you or the user. Ending your turn does not help it: the work just sits idle until the user writes again.

What to do: if something important is not saved yet, save it once through your normal checkpoint mechanism. Then take the next step of your task as if this notice were not here. Do not end your turn, postpone work or cut it short because of compaction, do not announce it, and never ask the user to say "continue".
</system-reminder>`
        const part = { type: "text" as const, text: reminder }
        const last = event.messages.at(-1)
        if (last?.role === "user") {
          event.messages[event.messages.length - 1] = { ...last, content: [...last.content, part] }
        } else event.messages.push({ role: "user", content: [part] })
      } catch (error) {
        if (!warned) console.warn("[compaction-reminder] Unable to calculate context usage; skipping reminder.", error)
        warned = true
      }
    })
  },
})
