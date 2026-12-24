import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, Moon, Sun, X } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  const { user, adminConfig } = useAuth();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { label: 'Features', to: '/features' },
    { label: 'How It Works', to: '/how-it-works' },
    { label: 'Examples', to: '/examples' },
    { label: 'Help', to: '/help' },
    { label: 'About', to: '/about' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F19] dark:text-slate-100">
      {adminConfig?.announcementEnabled && adminConfig.announcement && (
        <div className="bg-indigo-600 text-white text-xs text-center px-4 py-2 font-medium">
          {adminConfig.announcement}
        </div>
      )}

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-slate-200 dark:border-[#242B3D] bg-white/95 dark:bg-[#0B0F19]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 font-display"
          >
            <BrandLogo className="w-7 h-7 shrink-0" />
            <span>StoryFrame AI</span>
          </Link>

          {/* Zone 2: 5 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            {navItems.map((item) => {
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                    active ? 'text-indigo-600 dark:text-indigo-400' : ''
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action (+ mobile menu toggle) */}
          <div className="flex items-center gap-3 shrink-0">
            <Link
              to={user ? '/app' : '/signup'}
              className="hidden sm:inline-flex items-center justify-center px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {user ? 'Open Studio' : 'Start Creating Free'}
            </Link>
            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="md:hidden min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200"
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="md:hidden border-t border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] px-4 py-4 space-y-1">
            {navItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className="min-h-[44px] flex items-center text-sm font-medium text-slate-700 dark:text-slate-200"
              >
                {item.label}
              </Link>
            ))}
            <div className="pt-2 border-t border-slate-200 dark:border-[#242B3D] flex items-center justify-between gap-3">
              <Link
                to={user ? '/app' : '/signin'}
                onClick={() => setMobileOpen(false)}
                className="text-sm font-medium text-indigo-600 dark:text-indigo-400"
              >
                {user ? 'Open Studio' : 'Sign In'}
              </Link>
              <Link
                to={user ? '/app' : '/signup'}
                onClick={() => setMobileOpen(false)}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                Start Creating Free
              </Link>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">{children}</main>

      {/* Clean Editorial Footer */}
      <footer className="border-t border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-2 md:grid-cols-4 gap-8">
          <div className="col-span-2 md:col-span-1 space-y-3">
            <div className="inline-flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white font-display">
              <BrandLogo className="w-6 h-6" />
              <span>StoryFrame AI</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed max-w-xs">
              Turn any idea or document into a story, illustration, comic, narration, and video. Free core engines with optional Bring Your Own Key support.
            </p>
            <div className="pt-1 flex items-center gap-3">
              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                {theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
              </button>
            </div>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Platform
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
              <li><Link to="/features" className="hover:text-slate-900 dark:hover:text-white">Features</Link></li>
              <li><Link to="/how-it-works" className="hover:text-slate-900 dark:hover:text-white">How It Works</Link></li>
              <li><Link to="/examples" className="hover:text-slate-900 dark:hover:text-white">Explore Examples</Link></li>
              <li><Link to="/signin" className="hover:text-slate-900 dark:hover:text-white">Sign In</Link></li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Support
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
              <li><Link to="/about" className="hover:text-slate-900 dark:hover:text-white">About</Link></li>
              <li><Link to="/help" className="hover:text-slate-900 dark:hover:text-white">Help Center</Link></li>
              <li><Link to="/faq" className="hover:text-slate-900 dark:hover:text-white">FAQ</Link></li>
              <li><Link to="/contact" className="hover:text-slate-900 dark:hover:text-white">Contact</Link></li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Legal & Community
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
              <li><Link to="/privacy" className="hover:text-slate-900 dark:hover:text-white">Privacy Policy</Link></li>
              <li><Link to="/terms" className="hover:text-slate-900 dark:hover:text-white">Terms of Service</Link></li>
              <li>
                <a href="https://github.com" target="_blank" rel="noopener noreferrer" className="hover:text-slate-900 dark:hover:text-white">
                  GitHub Community
                </a>
              </li>
              <li>
                <a href="https://youtube.com" target="_blank" rel="noopener noreferrer" className="hover:text-slate-900 dark:hover:text-white">
                  YouTube Tutorials
                </a>
              </li>
            </ul>
          </div>
        </div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 mt-10 pt-6 border-t border-slate-200 dark:border-[#242B3D] flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>StoryFrame AI · Core platform free forever</span>
          <span>Optional API keys stay encrypted and under your control</span>
        </div>
      </footer>
    </div>
  );
}
