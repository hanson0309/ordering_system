import { BrowserRouter, Route, Routes } from 'react-router-dom'
import CartPage from './pages/CartPage'
import OrderConfirmationPage from './pages/OrderConfirmationPage'
import StoreLayout from './pages/StoreLayout'
import StorePage from './pages/StorePage'
import RegionPage from './pages/RegionPage'
import MyOrdersPage from './pages/MyOrdersPage'
import { LanguageProvider } from './lib/i18n'
import WhatsAppSupport from './components/WhatsAppSupport'

export default function App() {
  return <LanguageProvider><BrowserRouter><Routes>
    <Route path="/:slug/menu/:regionSlug" element={<RegionPage />} />
    <Route path="/:slug/orders" element={<MyOrdersPage />} />
    <Route path="/:slug/menu/:regionSlug/:locationSlug" element={<StoreLayout />}>
      <Route index element={<StorePage />} />
      <Route path="cart" element={<CartPage />} />
      <Route path="order/:orderId" element={<OrderConfirmationPage />} />
    </Route>
  </Routes><WhatsAppSupport /></BrowserRouter></LanguageProvider>
}
