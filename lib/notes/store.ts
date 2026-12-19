import "server-only"
import { promises as fs } from "node:fs"
import path from "node:path"
import { Storage, type File } from "@google-cloud/storage"
import { deriveTitleAndPreview, type Note, type NoteMeta } from "./text"

// Notes live as one markdown object per note (notes/<id>.md) with the title
// and preview kept in the object's metadata, and images as images/<name>.
// Production uses a Cloud Storage bucket (NOTES_BUCKET); local dev without a
// bucket falls back to a folder on disk.

export class ConflictError extends Error {
  constructor(public current: NoteMeta | null) {
    super("note changed since it was loaded")
  }
}

/**
 * ifVersion: undefined overwrites unconditionally, null requires that the note
 * does not exist yet, and a version string requires that it is still current.
 */
export type SaveOptions = { ifVersion?: string | null }

export type StoredImage = { data: Buffer; contentType: string }

export interface NotesStore {
  list(): Promise<NoteMeta[]>
  get(id: string): Promise<Note | null>
  save(id: string, body: string, opts: SaveOptions): Promise<NoteMeta>
  remove(id: string): Promise<void>
  saveImage(name: string, data: Buffer, contentType: string): Promise<void>
  getImage(name: string): Promise<StoredImage | null>
}

const noteKey = (id: string) => `notes/${id}.md`
const imageKey = (name: string) => `images/${name}`

function byUpdatedDesc(a: NoteMeta, b: NoteMeta) {
  return b.updated.localeCompare(a.updated)
}

function withoutBody({ id, title, preview, updated, version }: Note): NoteMeta {
  return { id, title, preview, updated, version }
}

function errorCode(err: unknown): number | undefined {
  const code = (err as { code?: unknown })?.code
  return typeof code === "number" ? code : undefined
}

class GcsStore implements NotesStore {
  private bucket

  constructor(bucketName: string) {
    this.bucket = new Storage().bucket(bucketName)
  }

  private meta(file: File): NoteMeta {
    const m = file.metadata
    const custom = (m.metadata ?? {}) as Record<string, string | undefined>
    return {
      id: file.name.slice("notes/".length, -".md".length),
      title: custom.title ?? "",
      preview: custom.preview ?? "",
      updated: m.updated ?? new Date(0).toISOString(),
      version: String(m.generation),
    }
  }

  async list() {
    const [files] = await this.bucket.getFiles({ prefix: "notes/" })
    return files.filter((f) => f.name.endsWith(".md")).map((f) => this.meta(f)).sort(byUpdatedDesc)
  }

  async get(id: string) {
    const file = this.bucket.file(noteKey(id))
    try {
      const [metadata] = await file.getMetadata()
      // Pin the generation so the body and the version always match.
      const [buf] = await this.bucket.file(file.name, { generation: metadata.generation }).download()
      file.metadata = metadata
      return { ...this.meta(file), body: buf.toString("utf8") }
    } catch (err) {
      if (errorCode(err) === 404) return null
      throw err
    }
  }

  async save(id: string, body: string, { ifVersion }: SaveOptions) {
    const file = this.bucket.file(noteKey(id))
    const { title, preview } = deriveTitleAndPreview(body)
    try {
      await file.save(body, {
        resumable: false,
        contentType: "text/markdown; charset=utf-8",
        metadata: { cacheControl: "no-store", metadata: { title, preview } },
        ...(ifVersion === undefined
          ? {}
          : { preconditionOpts: { ifGenerationMatch: ifVersion === null ? 0 : Number(ifVersion) } }),
      })
    } catch (err) {
      if (errorCode(err) === 412) {
        const current = await this.get(id)
        throw new ConflictError(current && withoutBody(current))
      }
      throw err
    }
    return this.meta(file)
  }

  async remove(id: string) {
    await this.bucket.file(noteKey(id)).delete({ ignoreNotFound: true })
  }

  async saveImage(name: string, data: Buffer, contentType: string) {
    await this.bucket.file(imageKey(name)).save(data, {
      resumable: false,
      contentType,
      preconditionOpts: { ifGenerationMatch: 0 },
    })
  }

  async getImage(name: string) {
    const file = this.bucket.file(imageKey(name))
    try {
      const [[data], [metadata]] = await Promise.all([file.download(), file.getMetadata()])
      return { data, contentType: metadata.contentType ?? "application/octet-stream" }
    } catch (err) {
      if (errorCode(err) === 404) return null
      throw err
    }
  }
}

// Dev-only store: same layout, on disk. Versions are a counter in a sidecar.
class DiskStore implements NotesStore {
  constructor(private root: string) {}

  private file(key: string) {
    return path.join(this.root, key)
  }

  private async readMeta(id: string): Promise<NoteMeta | null> {
    try {
      const raw = await fs.readFile(this.file(`${noteKey(id)}.json`), "utf8")
      return { id, ...JSON.parse(raw) }
    } catch {
      return null
    }
  }

  private async write(target: string, data: string | Buffer) {
    await fs.mkdir(path.dirname(target), { recursive: true })
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(tmp, data)
    await fs.rename(tmp, target)
  }

  async list() {
    let names: string[] = []
    try {
      names = await fs.readdir(this.file("notes"))
    } catch {
      return []
    }
    const ids = names.filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3))
    const metas = await Promise.all(ids.map((id) => this.readMeta(id)))
    return metas.filter((m): m is NoteMeta => m !== null).sort(byUpdatedDesc)
  }

  async get(id: string) {
    const meta = await this.readMeta(id)
    if (!meta) return null
    const body = await fs.readFile(this.file(noteKey(id)), "utf8")
    return { ...meta, body }
  }

  async save(id: string, body: string, { ifVersion }: SaveOptions) {
    const current = await this.readMeta(id)
    if (ifVersion !== undefined && (current?.version ?? null) !== ifVersion) {
      throw new ConflictError(current)
    }
    const fields = {
      ...deriveTitleAndPreview(body),
      updated: new Date().toISOString(),
      version: String(Number(current?.version ?? 0) + 1),
    }
    await this.write(this.file(noteKey(id)), body)
    await this.write(this.file(`${noteKey(id)}.json`), JSON.stringify(fields))
    return { id, ...fields }
  }

  async remove(id: string) {
    await fs.rm(this.file(noteKey(id)), { force: true })
    await fs.rm(this.file(`${noteKey(id)}.json`), { force: true })
  }

  async saveImage(name: string, data: Buffer, contentType: string) {
    await this.write(this.file(imageKey(name)), data)
    await this.write(this.file(`${imageKey(name)}.type`), contentType)
  }

  async getImage(name: string) {
    try {
      const [data, contentType] = await Promise.all([
        fs.readFile(this.file(imageKey(name))),
        fs.readFile(this.file(`${imageKey(name)}.type`), "utf8"),
      ])
      return { data, contentType }
    } catch {
      return null
    }
  }
}

let store: NotesStore | undefined

export function getNotesStore(): NotesStore {
  if (store) return store
  const bucket = process.env.NOTES_BUCKET
  if (bucket) {
    store = new GcsStore(bucket)
  } else if (process.env.NODE_ENV === "production") {
    throw new Error("NOTES_BUCKET is not set")
  } else {
    store = new DiskStore(path.resolve(process.env.NOTES_DATA_DIR ?? ".notes-data"))
  }
  return store
}
