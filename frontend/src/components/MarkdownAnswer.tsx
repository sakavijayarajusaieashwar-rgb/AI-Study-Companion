import type { ReactNode } from 'react'

const inlinePattern =
  /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\*([^*]+)\*|_([^_]+)_/g

function renderInline(source: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  let index = 0

  inlinePattern.lastIndex = 0
  while ((match = inlinePattern.exec(source)) !== null) {
    if (match.index > cursor) {
      nodes.push(source.slice(cursor, match.index))
    }

    const key = `${keyPrefix}-${index}`
    if (match[1] && match[2]) {
      nodes.push(
        <a href={match[2]} key={key} rel="noreferrer" target="_blank">
          {match[1]}
        </a>,
      )
    } else if (match[3] || match[4]) {
      nodes.push(<strong key={key}>{match[3] ?? match[4]}</strong>)
    } else if (match[5]) {
      nodes.push(<code key={key}>{match[5]}</code>)
    } else if (match[6] || match[7]) {
      nodes.push(<em key={key}>{match[6] ?? match[7]}</em>)
    }
    cursor = inlinePattern.lastIndex
    index += 1
  }

  if (cursor < source.length) {
    nodes.push(source.slice(cursor))
  }
  return nodes
}

function isBlockStart(line: string): boolean {
  return (
    /^```/.test(line) ||
    /^#{1,6}\s/.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line)
  )
}

export function MarkdownAnswer({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let lineIndex = 0

  while (lineIndex < lines.length) {
    const line = lines[lineIndex] ?? ''
    if (!line.trim()) {
      lineIndex += 1
      continue
    }

    if (/^```/.test(line)) {
      const codeLines: string[] = []
      lineIndex += 1
      while (lineIndex < lines.length && !/^```/.test(lines[lineIndex] ?? '')) {
        codeLines.push(lines[lineIndex] ?? '')
        lineIndex += 1
      }
      if (lineIndex < lines.length) lineIndex += 1
      blocks.push(
        <pre key={`block-${blocks.length}`}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      const tag = `h${heading[1]?.length ?? 1}` as
        | 'h1'
        | 'h2'
        | 'h3'
        | 'h4'
        | 'h5'
        | 'h6'
      const Heading = tag
      blocks.push(
        <Heading key={`block-${blocks.length}`}>
          {renderInline(heading[2] ?? '', `heading-${blocks.length}`)}
        </Heading>,
      )
      lineIndex += 1
      continue
    }

    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = []
      while (lineIndex < lines.length && /^\s*>/.test(lines[lineIndex] ?? '')) {
        quoteLines.push((lines[lineIndex] ?? '').replace(/^\s*>\s?/, ''))
        lineIndex += 1
      }
      blocks.push(
        <blockquote key={`block-${blocks.length}`}>
          {renderInline(quoteLines.join(' '), `quote-${blocks.length}`)}
        </blockquote>,
      )
      continue
    }

    const listMatch = line.match(/^\s*([-*+])\s+|^\s*(\d+)\.\s+/)
    if (listMatch) {
      const ordered = Boolean(listMatch[2])
      const items: string[] = []
      const itemPattern = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/
      while (lineIndex < lines.length && itemPattern.test(lines[lineIndex] ?? '')) {
        items.push((lines[lineIndex] ?? '').replace(itemPattern, ''))
        lineIndex += 1
      }
      const List = ordered ? 'ol' : 'ul'
      blocks.push(
        <List key={`block-${blocks.length}`}>
          {items.map((item, index) => (
            <li key={`item-${index}`}>
              {renderInline(item, `list-${blocks.length}-${index}`)}
            </li>
          ))}
        </List>,
      )
      continue
    }

    const paragraphLines = [line]
    lineIndex += 1
    while (
      lineIndex < lines.length &&
      (lines[lineIndex] ?? '').trim() &&
      !isBlockStart(lines[lineIndex] ?? '')
    ) {
      paragraphLines.push(lines[lineIndex] ?? '')
      lineIndex += 1
    }
    blocks.push(
      <p key={`block-${blocks.length}`}>
        {renderInline(paragraphLines.join('\n'), `paragraph-${blocks.length}`)}
      </p>,
    )
  }

  return <div className="markdown-answer">{blocks}</div>
}
