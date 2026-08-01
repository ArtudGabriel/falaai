import { useState } from 'react'
import { HistorySection } from './sections/history-section'
import { MeetingsSection } from './sections/meetings-section'
import { VocabularySection } from './sections/vocabulary-section'
import { EnginesSection } from './sections/engines-section'
import { ShortcutsSection } from './sections/shortcuts-section'
import './panel.css'

// Janela de Preferências.
//
// Barra de título NATIVA, de propósito. O app já tem uma superfície que quebra
// convenção (o sinal de gravação); a janela de configurações não é lugar para
// isso. Frame nativo dá minimizar/fechar corretos, respeita o tema do sistema e
// arrasta como qualquer janela do Windows — sem uma linha de código nossa.

const SECTIONS = [
  { id: 'history', label: 'Histórico' },
  { id: 'meetings', label: 'Reuniões' },
  { id: 'vocabulary', label: 'Vocabulário' },
  { id: 'engines', label: 'Transcrição' },
  { id: 'shortcuts', label: 'Atalhos' }
] as const

type SectionId = (typeof SECTIONS)[number]['id']

function BrandMark() {
  // Símbolo próprio: uma linha que se deforma, o mesmo gesto do sinal de
  // gravação. Não é o equalizador de barras da categoria.
  return (
    <svg width="22" height="16" viewBox="0 0 22 16" fill="none" aria-hidden="true">
      <path
        d="M1 8 C3 8, 3.5 3, 5.5 3 S8 13, 10 13 S12.5 2, 14.5 2 S17 10, 19 10 C20 10, 20.5 8, 21 8"
        stroke="var(--brand)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function Panel() {
  const [section, setSection] = useState<SectionId>('history')

  return (
    <div className="panel">
      <nav className="panel-sidebar" aria-label="Seções das preferências">
        <div className="panel-brand">
          <BrandMark />
          <span className="name">Fala.AI</span>
        </div>

        {SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="nav-item"
            aria-current={section === item.id ? 'page' : undefined}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main className="panel-content">
        <div className="panel-inner">
          {section === 'history' && <HistorySection />}
          {section === 'meetings' && <MeetingsSection />}
          {section === 'vocabulary' && <VocabularySection />}
          {section === 'engines' && <EnginesSection />}
          {section === 'shortcuts' && <ShortcutsSection />}
        </div>
      </main>
    </div>
  )
}
