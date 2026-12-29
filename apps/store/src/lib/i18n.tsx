import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type Language = 'zh' | 'en'

const translations: Record<Language, Record<string, string>> = {
  zh: {
    'Online ordering': 'Online ordering',
    'Shopping cart': '购物车',
    'Welcome': '欢迎光临',
    'Pick your favorites and order directly.': '选好喜欢的，直接下单。',
    'Order online, leave your contact details, and submit. The store will contact you to confirm.': '线上点单，填写联系方式后提交。店家收到订单后会尽快联系你确认。',
    'All': '全部',
    'Choose a meal date': '选择用餐日期',
    'Meal period': '用餐时段',
    'Add-ons': '加购品',
    'Lunch': '午餐',
    'Dinner': '晚餐',
    'Order by {time} (Malaysia time)': '请在马来西亚时间 {time} 前下单',
    'Menu is being prepared': '菜单正在准备中',
    'No products are currently available for purchase.': '店家暂时没有上架可购买的商品。',
    'Selected {count}': '已选 {count}',
    'Add to cart': '加入购物车',
    'Customize and add': '选择加料',
    'Customize your add-ons': '选择加料和酱料',
    'Required': '必选',
    'Optional': '可选',
    '{count} selected': '已选 {count} 项',
    'Close': '关闭',
    'Added to cart': '已加入购物车',
    '{count} items': '{count} 件商品',
    'View cart': '查看购物车',
    'Store not found': '找不到这家店',
    'Please check that the store link is correct.': '请确认店铺链接是否正确。',
    'Menu unavailable': '菜单暂时无法加载',
    'Please try again later.': '请稍后再试。',
    'Back to menu': '返回菜单',
    'Confirm order': '确认订单',
    'Your cart is empty': '购物车还是空的',
    'Choose products': '去选商品',
    'Order details': '订单内容',
    'Items subtotal': '商品小计',
    'Delivery fee': '配送费',
    'Delivery fee for this location: {fee} ({rule}), charged once per order.': '此地点配送费：{fee}（{rule}），每张订单收取一次。',
    'per item': '/ 件',
    'Remove': '移除',
    'Total': '合计',
    'Contact details': '联系资料',
    'The store will contact you by phone to confirm your order.': '店家会通过电话号码联系你确认订单。',
    'Name': '姓名',
    'Phone number': '电话号码',
    '1–3 English letters': '1–3 个英文字母',
    'e.g. Tan': '例如 Tan',
    'e.g. 0123456789': '例如 0123456789',
    'Enter a valid Malaysian mobile number starting with 011 to 019, with 10 or 11 digits.': '请输入正确的马来西亚手机号码：必须以 011 至 019 开头，共 10 或 11 位数字。',
    'Submitting...': '提交中…',
    'Submit order': '提交订单',
    'Payment receipt (required)': '付款单据（必传）',
    'Upload an image or PDF, up to 5 MB, before submitting.': '提交订单前请上传图片或 PDF 单据，最多 5 MB。',
    'Not specified': '未注明',
    'Store name': '店铺名',
    'Your cart contains an unavailable product. Please return to the menu.': '购物车中有商品已下架，请返回菜单检查。',
    'A meal in your cart has closed or is no longer available. Please return to the menu.': '购物车里的餐点已截止或不再供应，请返回菜单更新订单。',
    'The order deadline for a meal in your cart has passed. Please choose another date.': '购物车中有餐点已过截止时间，无法提交。请选择其他日期。',
    'The order deadline ({cutoff}, Malaysia time) has passed. Please choose another date.': '已超过 {cutoff}（马来西亚时间）的截单时间，无法提交。请选择其他日期。',
    'Please check your name and phone number.': '请检查姓名和电话号码。',
    'Order submission failed. Please try again later.': '订单提交失败，请稍后再试。',
    'Order submitted': '订单已提交',
    'Order number': '订单编号',
    'The store received your order and will contact you by phone to confirm.': '店家已经收到你的订单，会通过电话号码联系你确认。',
    'The order has been submitted. Keep the store contact details for confirmation.': '订单已经提交。请保留店家的联系方式以便确认。',
    'Continue ordering': '继续点单',
    'My orders': '我的订单',
    'Back to store selection': '返回选店铺',
    'Choose a store': '选择店铺',
    'No saved orders yet.': '还没有保存的订单。',
    'Saved on this device only. Clearing browser data or changing devices will remove these records.': '订单记录只保存在这台设备的浏览器中。清除浏览器资料或更换设备后，记录会消失。',
    'Clear order history': '清除订单记录',
    'Clear saved order history on this device?': '要清除这台设备上的订单记录吗？',
    'View order': '查看订单',
    'Submitted': '提交时间',
    'Pay using this QR code': '请使用这个二维码付款', 'Payment details': '付款资料', 'Bank transfer': '银行转账', 'Bank': '银行', 'Account number': '银行账号', 'Account name': '收款人姓名',
    'Seller payment QR code': '卖家收款二维码',
    'After payment, choose your receipt and it will upload automatically.': '付款后，选择付款单据即可自动上传。',
    'Choose payment receipt': '选择付款单据',
    'Uploading...': '上传中…',
    'Payment receipt uploaded': '付款单据已上传',
    'Cancel payment receipt': '取消已上传单据',
    'Cancelling...': '取消中…',
    'Payment receipt cancellation failed.': '取消付款单据失败。',
    'Payment receipt upload failed.': '付款单据上传失败。',
    'Payment receipt is too large.': '付款单据不能超过 5 MB。',
    'Choose an image or PDF receipt.': '请选择图片或 PDF 格式的付款单据。',
    'Decrease {name}': '减少 {name}',
    'Increase {name}': '增加 {name}',
    'Chinese': '中文',
    'English': 'EN',
  },
  en: {
    'Online ordering': 'Online ordering',
    'Shopping cart': 'Cart',
    'Welcome': 'Welcome',
    'Pick your favorites and order directly.': 'Pick your favorites and order directly.',
    'Order online, leave your contact details, and submit. The store will contact you to confirm.': 'Order online, leave your contact details, and submit. The store will contact you to confirm.',
    'All': 'All',
    'Choose a meal date': 'Choose a meal date',
    'Meal period': 'Meal period',
    'Add-ons': 'Add-ons',
    'Lunch': 'Lunch',
    'Dinner': 'Dinner',
    'Order by {time} (Malaysia time)': 'Order by {time} (Malaysia time)',
    'Menu is being prepared': 'Menu is being prepared',
    'No products are currently available for purchase.': 'No products are currently available for purchase.',
    'Selected {count}': 'Selected {count}',
    'Add to cart': 'Add to cart',
    'Added to cart': 'Added to cart',
    '{count} items': '{count} items',
    'View cart': 'View cart',
    'Store not found': 'Store not found',
    'Please check that the store link is correct.': 'Please check that the store link is correct.',
    'Menu unavailable': 'Menu unavailable',
    'Please try again later.': 'Please try again later.',
    'Back to menu': 'Back to menu',
    'Confirm order': 'Confirm order',
    'Your cart is empty': 'Your cart is empty',
    'Choose products': 'Choose products',
    'Order details': 'Order details',
    'Items subtotal': 'Items subtotal',
    'Delivery fee': 'Delivery fee',
    'Delivery fee for this location: {fee} ({rule}), charged once per order.': 'Delivery fee for this location: {fee} ({rule}), charged once per order.',
    'per item': '/ item',
    'Remove': 'Remove',
    'Total': 'Total',
    'Contact details': 'Contact details',
    'The store will contact you by phone to confirm your order.': 'The store will contact you by phone to confirm your order.',
    'Name': 'Name',
    'Phone number': 'Phone number',
    '1–3 English letters': '1–3 English letters',
    'e.g. Tan': 'e.g. Tan',
    'e.g. 0123456789': 'e.g. 0123456789',
    'Enter a valid Malaysian mobile number starting with 011 to 019, with 10 or 11 digits.': 'Enter a valid Malaysian mobile number starting with 011 to 019, with 10 or 11 digits.',
    'Submitting...': 'Submitting...',
    'Submit order': 'Submit order',
    'Payment receipt (required)': 'Payment receipt (required)',
    'Upload an image or PDF, up to 5 MB, before submitting.': 'Upload an image or PDF receipt up to 5 MB before submitting.',
    'Not specified': 'Not specified',
    'Store name': 'Store name',
    'Your cart contains an unavailable product. Please return to the menu.': 'Your cart contains an unavailable product. Please return to the menu.',
    'A meal in your cart has closed or is no longer available. Please return to the menu.': 'A meal in your cart has closed or is no longer available. Please return to the menu.',
    'Please check your name and phone number.': 'Please check your name and phone number.',
    'Order submission failed. Please try again later.': 'Order submission failed. Please try again later.',
    'Order submitted': 'Order submitted',
    'Order number': 'Order number',
    'The store received your order and will contact you by phone to confirm.': 'The store received your order and will contact you by phone to confirm.',
    'The order has been submitted. Keep the store contact details for confirmation.': 'The order has been submitted. Keep the store contact details for confirmation.',
    'Continue ordering': 'Continue ordering',
    'My orders': 'My orders',
    'Back to store selection': 'Back to store selection',
    'Choose a store': 'Choose a store',
    'No saved orders yet.': 'No saved orders yet.',
    'Saved on this device only. Clearing browser data or changing devices will remove these records.': 'Orders are saved only in this browser on this device. Clearing browser data or changing devices removes them.',
    'Clear order history': 'Clear order history',
    'Clear saved order history on this device?': 'Clear saved order history on this device?',
    'View order': 'View order',
    'Submitted': 'Submitted',
    'Pay using this QR code': 'Pay using this QR code', 'Payment details': 'Payment details', 'Bank transfer': 'Bank transfer', 'Bank': 'Bank', 'Account number': 'Account number', 'Account name': 'Account name',
    'Seller payment QR code': 'Seller payment QR code',
    'After payment, choose your receipt and it will upload automatically.': 'After payment, choose your receipt and it will upload automatically.',
    'Choose payment receipt': 'Choose payment receipt',
    'Uploading...': 'Uploading...',
    'Payment receipt uploaded': 'Payment receipt uploaded',
    'Cancel payment receipt': 'Cancel payment receipt',
    'Cancelling...': 'Cancelling...',
    'Payment receipt cancellation failed.': 'Payment receipt cancellation failed.',
    'Payment receipt upload failed.': 'Payment receipt upload failed.',
    'Payment receipt is too large.': 'Payment receipt cannot exceed 5 MB.',
    'Choose an image or PDF receipt.': 'Choose an image or PDF receipt.',
    'Decrease {name}': 'Decrease {name}',
    'Increase {name}': 'Increase {name}',
    'Chinese': '中文',
    'English': 'EN',
  },
}

interface LanguageContextValue {
  language: Language
  setLanguage: (language: Language) => void
  t: (key: string, values?: Record<string, string | number>) => string
}

const LanguageContext = createContext<LanguageContextValue | null>(null)

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    try {
      return localStorage.getItem('store-language') === 'zh' ? 'zh' : 'en'
    } catch {
      return 'en'
    }
  })

  const setLanguage = (next: Language) => {
    setLanguageState(next)
    try { localStorage.setItem('store-language', next) } catch { /* storage may be unavailable */ }
  }

  useEffect(() => { document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN' }, [language])
  const value = useMemo(() => ({ language, setLanguage, t: (key: string, values?: Record<string, string | number>) => {
    let result = translations[language][key] ?? key
    Object.entries(values ?? {}).forEach(([name, replacement]) => { result = result.replace(`{${name}}`, String(replacement)) })
    return result
  } }), [language])
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}

export function useLanguage() {
  const value = useContext(LanguageContext)
  if (!value) throw new Error('useLanguage must be used within LanguageProvider')
  return value
}

export function LanguageToggle() {
  const { language, setLanguage, t } = useLanguage()
  return <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Language">
    <button type="button" onClick={() => setLanguage('zh')} aria-pressed={language === 'zh'} className={`rounded-md px-2 py-1 text-xs font-semibold transition ${language === 'zh' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}>{t('Chinese')}</button>
    <button type="button" onClick={() => setLanguage('en')} aria-pressed={language === 'en'} className={`rounded-md px-2 py-1 text-xs font-semibold transition ${language === 'en' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}>{t('English')}</button>
  </div>
}
