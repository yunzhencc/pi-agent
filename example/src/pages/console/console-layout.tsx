import type { JSX, ReactNode } from 'react'
import { Link } from '@tanstack/react-router'

const navClass = 'flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-[#dddde0] no-underline hover:bg-white/8 aria-[current=page]:bg-[#28282b] aria-[current=page]:text-white'

export function ConsoleLayout({ section, children }: { section: 'storage' | 'providers' | 'models' | 'search-providers' | 'services', children: ReactNode }): JSX.Element {
  return (
    <div className="min-h-dvh bg-[#161616] text-[#f1f1f2] sm:grid sm:grid-cols-[208px_minmax(0,1fr)]">
      <aside className="border-white/8 bg-[#121212] px-4 py-5 sm:min-h-dvh sm:border-e" aria-label="控制台侧栏">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-[#aaaab0] no-underline hover:text-white">← 返回创作台</Link>
        <h2 className="mt-8 mb-4 px-2 text-base font-semibold">控制台</h2>
        <nav className="grid gap-1" aria-label="控制台导航">
          <Link
            to="/console"
            activeOptions={{ exact: true }}
            aria-current={section === 'storage'
              ? 'page'
              : undefined}
            className={navClass}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
              <ellipse cx="12" cy="5" rx="8" ry="3" />
              <path d="M4 5v14C4 23 20 23 20 19V5M4 12c0 4 16 4 16 0" />
            </svg>
            对象存储
          </Link>
          <Link
            to="/console/providers"
            aria-current={section === 'providers'
              ? 'page'
              : undefined}
            className={navClass}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <rect x="5" y="5" width="14" height="14" rx="3" />
              <path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
            </svg>
            模型供应商
          </Link>
          <Link
            to="/console/models"
            aria-current={section === 'models'
              ? 'page'
              : undefined}
            className={navClass}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4" />
            </svg>
            模型配置
          </Link>
          <Link
            to="/console/search-providers"
            aria-current={section === 'search-providers'
              ? 'page'
              : undefined}
            className={navClass}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            搜索供应商
          </Link>
          <Link
            to="/console/services"
            aria-current={section === 'services'
              ? 'page'
              : undefined}
            className={navClass}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 7h4m4 0h8M4 17h8m4 0h4" />
              <circle cx="10" cy="7" r="2" />
              <circle cx="14" cy="17" r="2" />
            </svg>
            服务设置
          </Link>
        </nav>
      </aside>
      {children}
    </div>
  )
}
