import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  HelpCircle,
  X,
  CheckCircle2,
  AlertTriangle,
  Lightbulb,
  Search,
  BookOpen,
} from 'lucide-react';
import {
  ALL_HELP_KEYS,
  HELP_TOPICS,
  type HelpGuideKey,
  type HelpTopic,
} from '../lib/helpGuides';

interface HelpToggleProps {
  guideKeys?: HelpGuideKey[];
  showAllGuides?: boolean;
  buttonLabel?: string;
  modalTitle?: string;
  compact?: boolean;
  className?: string;
}

const SECTION_ORDER: HelpTopic['section'][] = [
  'Grupos y Settle Up',
  'Resumen y Liquidez',
  'Movimientos y Bancos',
  'Ajustes y Reglas',
];

export function HelpToggle({
  guideKeys,
  showAllGuides = false,
  buttonLabel = '¿Cómo funciona?',
  modalTitle,
  compact = false,
  className = '',
}: HelpToggleProps) {
  const keys = useMemo(
    () =>
      showAllGuides
        ? ALL_HELP_KEYS
        : guideKeys && guideKeys.length > 0
          ? guideKeys
          : ALL_HELP_KEYS,
    [showAllGuides, guideKeys]
  );

  const [open, setOpen] = useState(false);
  const [selectedKey, setSelectedKey] = useState<HelpGuideKey>(keys[0]);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  function openModal() {
    setSelectedKey(keys[0]);
    setSearch('');
    setOpen(true);
  }

  const filteredTopics = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = keys.map((k) => HELP_TOPICS[k]).filter(Boolean);
    if (!q) return list;
    return list.filter((t) =>
      `${t.title} ${t.shortLabel} ${t.section} ${t.summary} ${t.example} ${t.whenToUse.join(' ')} ${t.avoidWhen.join(' ')}`
        .toLowerCase()
        .includes(q)
    );
  }, [keys, search]);

  const activeTopic =
    filteredTopics.find((t) => t.key === selectedKey) ??
    filteredTopics[0] ??
    HELP_TOPICS[keys[0]];

  const resolvedTitle =
    modalTitle ??
    (showAllGuides
      ? 'Guía práctica de funciones'
      : keys.length === 1
        ? activeTopic.title
        : 'Guía rápida');

  const modalContent =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={resolvedTitle}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-xl bg-slate-900 border border-slate-700/80 rounded-t-3xl sm:rounded-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl"
            >
              {/* Cabecera fija */}
              <div className="bg-slate-900/95 flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
                    {showAllGuides ? (
                      <BookOpen className="w-4 h-4" />
                    ) : (
                      <HelpCircle className="w-4 h-4" />
                    )}
                  </div>
                  <h3 className="text-sm sm:text-base font-bold text-white truncate">
                    {resolvedTitle}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
                  aria-label="Cerrar ayuda"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Buscador si es manual completo + pestañas si hay más de un tema */}
              {(showAllGuides || keys.length > 1) && (
                <div className="px-5 pt-3.5 pb-2.5 border-b border-slate-800/80 bg-slate-950/60 space-y-2.5 shrink-0">
                  {showAllGuides && (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Buscar tema (ej. saldar, corte, csv, reajuste, liquidez...)"
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-sky-500"
                      />
                    </div>
                  )}

                  {showAllGuides ? (
                    <div className="max-h-36 overflow-y-auto space-y-2 pr-1">
                      {SECTION_ORDER.map((sectionName) => {
                        const groupTopics = filteredTopics.filter(
                          (t) => t.section === sectionName
                        );
                        if (groupTopics.length === 0) return null;
                        return (
                          <div key={sectionName} className="space-y-1">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                              {sectionName}
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {groupTopics.map((t) => {
                                const isActive = activeTopic?.key === t.key;
                                return (
                                  <button
                                    key={t.key}
                                    type="button"
                                    onClick={() => setSelectedKey(t.key)}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                                      isActive
                                        ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                                    }`}
                                  >
                                    {t.shortLabel}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {filteredTopics.map((t) => {
                        const isActive = activeTopic?.key === t.key;
                        return (
                          <button
                            key={t.key}
                            type="button"
                            onClick={() => setSelectedKey(t.key)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                              isActive
                                ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                            }`}
                          >
                            {t.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Contenido del tema seleccionado */}
              <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
                {filteredTopics.length === 0 ? (
                  <p className="text-center text-slate-400 py-8">
                    No hay ninguna guía que coincida con "{search}".
                  </p>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      {(showAllGuides || keys.length > 1) && (
                        <h4 className="text-sm font-bold text-white">
                          {activeTopic.title}
                        </h4>
                      )}
                      <p className="text-slate-200 leading-relaxed text-[13px]">
                        {activeTopic.summary}
                      </p>
                    </div>

                    {activeTopic.whenToUse.length > 0 && (
                      <div className="bg-emerald-500/8 border border-emerald-500/25 rounded-xl p-3.5 space-y-2">
                        <p className="font-bold text-emerald-300 flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          Cuándo usarlo
                        </p>
                        <ul className="space-y-1.5 text-slate-200 leading-relaxed">
                          {activeTopic.whenToUse.map((item, i) => (
                            <li key={i} className="flex items-start gap-2">
                              <span className="text-emerald-400 mt-0.5">•</span>
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {activeTopic.avoidWhen.length > 0 && (
                      <div className="bg-amber-500/8 border border-amber-500/25 rounded-xl p-3.5 space-y-2">
                        <p className="font-bold text-amber-300 flex items-center gap-1.5">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          Evita este error
                        </p>
                        <ul className="space-y-1.5 text-slate-200 leading-relaxed">
                          {activeTopic.avoidWhen.map((item, i) => (
                            <li key={i} className="flex items-start gap-2">
                              <span className="text-amber-400 mt-0.5">•</span>
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                      <p className="font-bold text-sky-300 flex items-center gap-1.5">
                        <Lightbulb className="w-4 h-4 shrink-0" />
                        Ejemplo práctico
                      </p>
                      <p className="text-slate-300 leading-relaxed">
                        {activeTopic.example}
                      </p>
                    </div>
                  </>
                )}
              </div>

              {/* Pie fijo */}
              <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/70 flex justify-end shrink-0">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="px-4 py-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs rounded-xl cursor-pointer transition"
                >
                  Entendido
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          openModal();
        }}
        title={buttonLabel}
        className={`inline-flex items-center gap-1.5 rounded-xl border transition cursor-pointer shrink-0 ${
          compact
            ? 'px-2 py-1 text-[11px] bg-slate-900/90 hover:bg-slate-800 border-slate-700/80 text-sky-300'
            : 'px-2.5 py-1.5 text-xs font-semibold bg-sky-500/10 hover:bg-sky-500/20 border-sky-500/30 text-sky-300'
        } ${className}`}
      >
        <HelpCircle className={compact ? 'w-3.5 h-3.5 shrink-0' : 'w-4 h-4 shrink-0'} />
        {(!compact || buttonLabel !== '?') && <span>{buttonLabel}</span>}
      </button>
      {modalContent}
    </>
  );
}
