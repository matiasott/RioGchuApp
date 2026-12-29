import { Bell } from 'lucide-react';

export interface TopBarProps {
  activeSection: string;
  onCreateAlertClick: () => void;
}

const NAV_LINKS = [
  { id: 'panorama', label: 'Panorama' },
  { id: 'mapa', label: 'Simulador' },
  { id: 'evolucion', label: 'Histórico' },
  { id: 'alertas', label: 'Alertas' },
  { id: 'noticias', label: 'Noticias' },
] as const;

export function TopBar({ activeSection, onCreateAlertClick }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0b1120]/95 backdrop-blur-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        <a
          href="#panorama"
          className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
        >
          Río Gualeguaychú
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {NAV_LINKS.map((link) => {
            const isActive = activeSection === link.id;
            return (
              <a
                key={link.id}
                href={`#${link.id}`}
                className={`whitespace-nowrap shrink-0 transition-colors duration-150 ${
                  isActive
                    ? 'text-sky-700 dark:text-sky-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {link.label}
              </a>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={onCreateAlertClick}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-700 hover:bg-sky-800 dark:bg-sky-500 dark:hover:bg-sky-400 text-white dark:text-slate-950 text-xs sm:text-sm font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#0b1120]"
        >
          <Bell className="w-4 h-4" />
          <span>Nueva alerta</span>
        </button>
      </div>
    </header>
  );
}
