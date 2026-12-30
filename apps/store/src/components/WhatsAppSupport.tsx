import { useLanguage } from '../lib/i18n'

export default function WhatsAppSupport() {
  const { language } = useLanguage()
  const message = language === 'zh'
    ? '系统有任何问题，可以联系我'
    : 'Questions about the ordering system? Contact me'

  return <a
    href="https://wa.me/h4ns0n_n9"
    target="_blank"
    rel="noopener noreferrer"
    aria-label={`${message}，WhatsApp @h4ns0n_n9`}
    className="whatsapp-support fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-30 flex size-12 items-center justify-center rounded-full bg-[#25D366] text-white shadow-lg shadow-slate-900/15 transition hover:shadow-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 sm:size-auto sm:max-w-[calc(100vw-2rem)] sm:justify-start sm:gap-3 sm:rounded-2xl sm:border sm:border-emerald-200 sm:bg-white sm:px-3 sm:py-2.5 sm:text-left sm:hover:border-emerald-400"
  >
    <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-white" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" className="size-7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.7-1.2A9 9 0 1 0 12 3Z" />
        <path d="M8.1 8.1c.3-.4.7-.4 1-.1l1.2 1.5c.2.3.2.6 0 .9l-.6.8a7.5 7.5 0 0 0 3.1 3.1l.8-.6c.3-.2.6-.2.9 0l1.5 1.2c.3.3.3.7-.1 1-.6.6-1.3.9-2.1.7-3.5-.8-6-3.3-6.8-6.8-.2-.8.1-1.5.7-2.1Z" />
      </svg>
    </span>
    <span className="hidden min-w-0 sm:block">
      <span className="block text-xs font-medium leading-5 text-slate-600">{message}</span>
      <span className="block text-sm font-semibold leading-5 text-slate-950">WhatsApp · @h4ns0n_n9</span>
    </span>
  </a>
}
