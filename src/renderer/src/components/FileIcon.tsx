import {
  BookOpen,
  Braces,
  CodeXml,
  Container,
  Database,
  File,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  Image,
  KeyRound,
  Link,
  Lock,
  Package,
  Settings,
  SlidersHorizontal,
  Terminal
} from 'lucide-react'
import type { ReactNode } from 'react'

type Tone =
  | 'blue'
  | 'yellow'
  | 'orange'
  | 'purple'
  | 'green'
  | 'cyan'
  | 'red'
  | 'muted'
  | 'folder'
  | 'default'

export type FileIconProps = {
  name: string
  kind?: 'file' | 'directory' | 'link'
  expanded?: boolean
  size?: number
  className?: string
}

function baseName(input: string): string {
  const normalized = input.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  return slash >= 0 ? normalized.slice(slash + 1) : normalized
}

function fileExtension(lowerName: string): string {
  const dot = lowerName.lastIndexOf('.')
  if (dot <= 0 || dot === lowerName.length - 1) return ''
  return lowerName.slice(dot + 1)
}

function BadgeGlyph({
  label,
  size,
  className
}: {
  label: string
  size: number
  className: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1.5"
        y="2"
        width="13"
        height="12"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <text
        x="8"
        y="10.6"
        textAnchor="middle"
        fill="currentColor"
        fontSize="6.7"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
        letterSpacing="-0.03em"
      >
        {label}
      </text>
    </svg>
  )
}

function MarkdownGlyph({
  size,
  className
}: {
  size: number
  className: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1.5"
        y="2.5"
        width="13"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M4 10.5V5.5L6 8L8 5.5V10.5M11.5 5.5V10.5M11.5 10.5L10 9M11.5 10.5L13 9"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CssGlyph({ size, className }: { size: number; className: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M6.2 3.2L4.8 12.8M11.2 3.2L9.8 12.8M3 6.2H13M2.5 9.8H12.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

function resolveFileIcon(
  name: string,
  size: number,
  buildClass: (tone: Tone) => string
): ReactNode {
  const lower = baseName(name).toLowerCase()

  // Lockfiles
  if (
    lower === 'pnpm-lock.yaml' ||
    lower === 'package-lock.json' ||
    lower === 'cargo.lock' ||
    lower === 'yarn.lock' ||
    lower === 'bun.lock' ||
    lower === 'bun.lockb' ||
    lower === 'composer.lock' ||
    lower === 'poetry.lock' ||
    lower === 'gemfile.lock' ||
    lower.endsWith('.lock')
  ) {
    return (
      <Lock size={size} className={buildClass('muted')} aria-hidden="true" />
    )
  }

  // Specific filenames
  if (lower === 'package.json') {
    return (
      <Package
        size={size}
        className={buildClass('green')}
        aria-hidden="true"
      />
    )
  }
  if (
    lower === 'tsconfig.json' ||
    (lower.startsWith('tsconfig.') && lower.endsWith('.json'))
  ) {
    return (
      <Settings
        size={size}
        className={buildClass('blue')}
        aria-hidden="true"
      />
    )
  }
  if (lower === 'cargo.toml') {
    return (
      <Package
        size={size}
        className={buildClass('orange')}
        aria-hidden="true"
      />
    )
  }
  if (
    lower === 'dockerfile' ||
    lower.startsWith('dockerfile.') ||
    lower.endsWith('.dockerfile')
  ) {
    return (
      <Container
        size={size}
        className={buildClass('cyan')}
        aria-hidden="true"
      />
    )
  }
  if (
    lower === '.gitignore' ||
    lower === '.gitattributes' ||
    lower === '.gitmodules'
  ) {
    return (
      <GitBranch
        size={size}
        className={buildClass('red')}
        aria-hidden="true"
      />
    )
  }
  if (lower === '.env' || lower.startsWith('.env.')) {
    return (
      <KeyRound
        size={size}
        className={buildClass('yellow')}
        aria-hidden="true"
      />
    )
  }
  if (lower === 'readme.md' || lower === 'readme') {
    return (
      <BookOpen
        size={size}
        className={buildClass('blue')}
        aria-hidden="true"
      />
    )
  }

  // Extensions
  const ext = fileExtension(lower)
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return <BadgeGlyph label="TS" size={size} className={buildClass('blue')} />
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return (
        <BadgeGlyph label="JS" size={size} className={buildClass('yellow')} />
      )
    case 'html':
    case 'htm':
      return (
        <CodeXml
          size={size}
          className={buildClass('orange')}
          aria-hidden="true"
        />
      )
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return <CssGlyph size={size} className={buildClass('purple')} />
    case 'json':
    case 'jsonc':
      return (
        <Braces
          size={size}
          className={buildClass('yellow')}
          aria-hidden="true"
        />
      )
    case 'md':
    case 'mdx':
      return <MarkdownGlyph size={size} className={buildClass('blue')} />
    case 'rs':
      return (
        <BadgeGlyph label="RS" size={size} className={buildClass('orange')} />
      )
    case 'py':
      return (
        <BadgeGlyph label="PY" size={size} className={buildClass('green')} />
      )
    case 'sql':
      return (
        <Database
          size={size}
          className={buildClass('cyan')}
          aria-hidden="true"
        />
      )
    case 'yml':
    case 'yaml':
      return (
        <FileCode2
          size={size}
          className={buildClass('purple')}
          aria-hidden="true"
        />
      )
    case 'toml':
      return (
        <SlidersHorizontal
          size={size}
          className={buildClass('orange')}
          aria-hidden="true"
        />
      )
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
      return (
        <Terminal
          size={size}
          className={buildClass('green')}
          aria-hidden="true"
        />
      )
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'svg':
    case 'webp':
    case 'gif':
    case 'ico':
    case 'bmp':
    case 'avif':
      return (
        <Image
          size={size}
          className={buildClass('purple')}
          aria-hidden="true"
        />
      )
    default:
      return (
        <File
          size={size}
          className={buildClass('default')}
          aria-hidden="true"
        />
      )
  }
}

export function FileIcon({
  name,
  kind = 'file',
  expanded = false,
  size = 14,
  className
}: FileIconProps) {
  const buildClass = (tone: Tone) =>
    className
      ? `file-icon file-icon--${tone} ${className}`
      : `file-icon file-icon--${tone}`

  if (kind === 'link') {
    return (
      <Link size={size} className={buildClass('muted')} aria-hidden="true" />
    )
  }

  if (kind === 'directory') {
    const FolderIcon = expanded ? FolderOpen : Folder
    return (
      <FolderIcon
        size={size}
        className={buildClass('folder')}
        aria-hidden="true"
      />
    )
  }

  return resolveFileIcon(name, size, buildClass)
}
