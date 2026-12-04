import { Link, useLocation, useParams } from 'react-router-dom'
import { useState } from 'react'
import { deletePaymentReceipt, uploadPaymentReceipt } from '../lib/api'
import { LanguageToggle, useLanguage } from '../lib/i18n'
import { getPublicStorePath, getStoreUrlBase } from '../lib/storePath'
import { isConfirmation, readConfirmation } from '../lib/orderStorage'
import { useStore } from '../lib/StoreContext'
import OrderContext from '../components/OrderContext'
import OrderSummary from '../components/OrderSummary'

export default function OrderConfirmationPage() {
  const { slug, regionSlug, locationSlug, orderId = '' } = useParams<{ slug: string; regionSlug?: string; locationSlug?: string; orderId: string }>()
  const path = getPublicStorePath(slug, regionSlug, locationSlug)
  const base = getStoreUrlBase(slug, regionSlug, locationSlug)
  const location = useLocation()
  const order = isConfirmation(location.state, orderId) ? location.state : readConfirmation(path, orderId)
  const { store, status } = useStore()
  const { t } = useLanguage()
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [uploadState, setUploadState] = useState<'idle' | 'uploading' | 'uploaded' | 'cancelling' | 'error'>('idle')
  const [uploadError, setUploadError] = useState<string | null>(null)
  const busy = uploadState === 'uploading' || uploadState === 'cancelling'
  async function uploadReceipt(file: File) {
    if (!order || busy) return
    setUploadState('uploading'); setUploadError(null)
    try { await uploadPaymentReceipt(path, order.orderId, file); setUploadState('uploaded') }
    catch (error) { setUploadState('error'); setUploadError(t(error instanceof Error && error.message === 'file_too_large' ? 'Payment receipt is too large.' : 'Payment receipt upload failed.')) }
  }
  async function cancelReceipt() {
    if (!order || busy) return
    setUploadState('cancelling'); setUploadError(null)
    try { await deletePaymentReceipt(path, order.orderId); setSelectedFile(null); setUploadState('idle') }
    catch { setUploadState('uploaded'); setUploadError(t('Payment receipt cancellation failed.')) }
  }
  function chooseFile(file: File | undefined) {
    if (!file || busy) return
    if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type)) { setUploadError(t('Choose an image or PDF receipt.')); return }
    if (file.size > 5 * 1024 * 1024) { setUploadError(t('Payment receipt is too large.')); return }
    setSelectedFile(file); void uploadReceipt(file)
  }
  return <div className="min-h-screen bg-[#f6f7f4] px-4 py-6 text-slate-950">
    <main className="mx-auto max-w-lg space-y-5">
      <div className="flex justify-end"><LanguageToggle /></div>
      <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-7">
        <div className="text-center">
          {order && <div aria-hidden="true" className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-2xl text-emerald-700">✓</div>}
          <h1 className="mt-3 text-2xl font-semibold">{t(order ? 'Order submitted' : 'Order details unavailable')}</h1>
          {order ? <><p className="mt-3 break-all text-sm text-slate-600">{t('Order number')}: <span className="font-semibold text-slate-950">{order.orderNumber}</span></p><p className="mt-2 text-sm text-slate-500">{t('Keep this page or take a screenshot of your order.')}</p></> : <p className="mt-3 text-sm text-slate-600">{t('This device has no saved details for this order. Check your confirmation before ordering again.')}</p>}
        </div>
        {order && <div className="mt-6 space-y-5">
          <OrderContext location={order.summary.location} region={order.summary.region} slots={order.summary.items} />
          <OrderSummary items={order.summary.items} totalSen={order.totalSen} deliveryFeeSen={order.deliveryFeeSen} />
          {order.summary.customer && <div className="border-t border-slate-200 pt-4 text-sm"><h2 className="font-semibold">{t('Contact details')}</h2><p className="mt-2 break-words">{order.summary.customer.name}</p><p className="mt-1">{order.summary.customer.phone}</p></div>}
          {order.summary.remark && <div className="text-sm"><h2 className="font-semibold">{t('Order remark')}</h2><p className="mt-1 whitespace-pre-wrap break-words text-slate-600">{order.summary.remark}</p></div>}
        </div>}
      </section>
      {order && store?.paymentQrUrl && <section className="rounded-xl border border-slate-200 bg-white p-5 text-center">
        <h2 className="font-semibold">{t('Pay using this QR code')}</h2>
        <img src={store.paymentQrUrl} alt={t('Seller payment QR code')} className="mx-auto mt-3 max-h-56 w-auto max-w-full object-contain" />
        <p className="mt-3 text-sm text-slate-600">{t('After payment, choose your receipt and it will upload automatically.')}</p>
        <label className="mt-4 block rounded-lg border border-dashed border-slate-300 px-3 py-3 text-sm text-slate-600"><span className="break-all">{selectedFile?.name ?? t('Choose payment receipt')}</span><input aria-label={t('Choose payment receipt')} type="file" disabled={busy} accept="image/png,image/jpeg,image/webp,application/pdf" className="mt-2 block w-full text-sm" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; chooseFile(file) }} /></label>
        {uploadState === 'uploading' && <p role="status" className="mt-3 text-sm">{t('Uploading...')}</p>}
        {uploadState === 'uploaded' && <div className="mt-3 space-y-2"><p role="status" className="text-sm text-emerald-700">{t('Payment receipt uploaded')}</p><button type="button" onClick={() => void cancelReceipt()} className="min-h-11 w-full rounded-lg border border-red-200 px-4 text-sm text-red-700">{t('Cancel payment receipt')}</button></div>}
        {uploadState === 'cancelling' && <p role="status" className="mt-3 text-sm">{t('Cancelling...')}</p>}
        {uploadError && <p role="alert" className="mt-3 text-sm text-red-700">{uploadError}</p>}
      </section>}
      {order && status === 'loading' && <p role="status" className="text-sm text-slate-600">{t('Loading payment details...')}</p>}
      {order && status === 'error' && <p role="alert" className="text-sm text-red-700">{t('Payment details could not be loaded. Refresh this page to try again.')}</p>}
      <Link to={base} className="flex min-h-12 items-center justify-center rounded-xl bg-slate-950 px-5 py-3 text-sm font-semibold text-white">{t(order ? 'Continue ordering' : 'Back to menu')}</Link>
    </main>
  </div>
}
