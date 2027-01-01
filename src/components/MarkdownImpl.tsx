/** Formatted text in the chat and in notes; its looks are .said in index.css. Loaded only when needed. */
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

export default function MarkdownImpl({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>, img: () => null }}>{text}</ReactMarkdown>
}
