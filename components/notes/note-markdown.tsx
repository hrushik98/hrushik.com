import type { ReactNode } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

// Compact markdown styles for notes. The blog renderer is tuned for long reads;
// notes want tighter spacing and images at their natural size.
export function NoteMarkdown({ content }: { content: string }) {
  return (
    <div className="text-[15px] leading-[1.7] text-neutral-700 [&>*:first-child]:mt-0">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => <h1 className="mt-7 mb-2 text-[20px] font-semibold text-neutral-900">{children}</h1>,
          h2: ({ children }) => <h2 className="mt-6 mb-2 text-[17px] font-semibold text-neutral-900">{children}</h2>,
          h3: ({ children }) => <h3 className="mt-5 mb-1.5 text-[15px] font-semibold text-neutral-900">{children}</h3>,
          h4: ({ children }) => <h4 className="mt-4 mb-1 text-[14px] font-semibold text-neutral-700">{children}</h4>,
          p: ({ children }) => <p className="my-3">{children}</p>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer" className="link text-neutral-900">
              {children}
            </a>
          ),
          strong: ({ children }) => <strong className="font-semibold text-neutral-900">{children}</strong>,
          hr: () => <hr className="my-6 border-neutral-200" />,
          blockquote: ({ children }) => (
            <blockquote className="my-3 border-l-2 border-neutral-200 pl-4 text-neutral-500">{children}</blockquote>
          ),
          ul: ({ children }) => <ul className="my-3 list-disc space-y-1 pl-5 marker:text-neutral-300">{children}</ul>,
          ol: ({ children }) => <ol className="my-3 list-decimal space-y-1 pl-5 marker:text-neutral-400">{children}</ol>,
          li: ({ children, className }) =>
            className?.includes("task-list-item") ? (
              // Checkbox sits where a bullet would, so mixed lists line up.
              <li className="-ml-5 flex list-none items-baseline gap-2.5 [&>input]:translate-y-[1px]">
                {children}
              </li>
            ) : (
              <li className="pl-1">{children}</li>
            ),
          code: ({ children, className }: { children?: ReactNode; className?: string }) => {
            const block = /language-/.test(className ?? "") || String(children).includes("\n")
            return block ? (
              <code className="font-mono text-[13px] leading-relaxed text-neutral-800">{children}</code>
            ) : (
              <code className="rounded bg-neutral-100 px-1 py-0.5 font-mono text-[0.85em] text-neutral-800">{children}</code>
            )
          },
          pre: ({ children }) => (
            <pre className="my-4 overflow-x-auto rounded-lg border border-neutral-200 bg-neutral-50 p-3.5">{children}</pre>
          ),
          table: ({ children }) => (
            <div className="my-4 overflow-x-auto rounded-lg border border-neutral-200">
              <table className="w-full border-collapse text-left text-[14px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-neutral-50">{children}</thead>,
          th: ({ children }) => <th className="border-b border-neutral-200 px-3 py-2 font-medium text-neutral-900">{children}</th>,
          td: ({ children }) => <td className="border-b border-neutral-100 px-3 py-2 align-top text-neutral-600">{children}</td>,
          img: ({ src, alt }) =>
            typeof src === "string" ? (
              <a href={src} target="_blank" rel="noopener noreferrer" className="my-4 block w-fit max-w-full">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={alt ?? ""} loading="lazy" className="max-h-[70vh] max-w-full rounded-lg border border-neutral-200" />
              </a>
            ) : null,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
