import { sql } from 'drizzle-orm'
import type { ProductKitchenCategory, AddonKitchenCategory } from '../../../../shared/kitchen'
import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
  primaryKey,
} from 'drizzle-orm/sqlite-core'

// ---------------------------------------------------------------------------
// Identity and organization
// ---------------------------------------------------------------------------

export const tenants = sqliteTable('tenants', {
  id: text('id').primaryKey(),
  accountUserId: text('account_user_id').references(() => users.id),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  status: text('status', { enum: ['active', 'suspended'] })
    .notNull()
    .default('active'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('tenants_slug_unique').on(table.slug),
])

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  username: text('username'),
  passwordHash: text('password_hash').notNull(),
  // Platform-level cross-tenant permission. Never implied by any
  // tenant-scoped role; must be explicitly granted out of band.
  isPlatformAdmin: integer('is_platform_admin', { mode: 'boolean' })
    .notNull()
    .default(false),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('users_email_unique').on(table.email),
])

export const memberships = sqliteTable('memberships', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  role: text('role', { enum: ['owner', 'admin', 'staff', 'viewer'] }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('memberships_user_tenant_unique').on(table.userId, table.tenantId),
  index('memberships_tenant_idx').on(table.tenantId),
])

export const regions = sqliteTable('regions', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  paymentQrKey: text('payment_qr_key'),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('regions_tenant_slug_unique').on(table.tenantId, table.slug),
  index('regions_tenant_idx').on(table.tenantId),
])

export const pricingRules = sqliteTable('pricing_rules', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  deliveryFeeSen: integer('delivery_fee_sen').notNull().default(0),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('pricing_rules_tenant_name_unique').on(table.tenantId, table.name),
  index('pricing_rules_tenant_sort_idx').on(table.tenantId, table.sortOrder),
])

export const branches = sqliteTable('branches', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  regionId: text('region_id').notNull().references(() => regions.id),
  name: text('name').notNull(),
  slug: text('slug'),
  address: text('address'),
  paymentQrKey: text('payment_qr_key'),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  pricingRuleId: text('pricing_rule_id').references(() => pricingRules.id),
  deliveryPeriod: text('delivery_period', { enum: ['lunch', 'dinner'] }),
  availableMealPeriods: text('available_meal_periods').notNull().default('["lunch","dinner"]'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  index('branches_tenant_idx').on(table.tenantId),
  index('branches_region_idx').on(table.regionId),
  uniqueIndex('branches_region_slug_unique').on(table.regionId, table.slug),
])

export const branchAliases = sqliteTable('branch_aliases', {
  regionId: text('region_id').notNull().references(() => regions.id),
  slug: text('slug').notNull(),
  branchId: text('branch_id').notNull().references(() => branches.id, { onDelete: 'cascade' }),
}, (table) => [
  uniqueIndex('branch_aliases_region_slug_unique').on(table.regionId, table.slug),
])

export const tenantSettings = sqliteTable('tenant_settings', {
  tenantId: text('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  businessInfo: text('business_info', { mode: 'json' }),
  paymentQrKey: text('payment_qr_key'),
  orderListSendTime: text('order_list_send_time'),
  orderListLastSentDate: text('order_list_last_sent_date'),
  receiptRetentionDays: integer('receipt_retention_days').notNull().default(90),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

// Cross-tenant settings are reserved for platform-level configuration. Secret
// values are encrypted by the application before they reach this table.
export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export const accountTelegramSettings = sqliteTable('account_telegram_settings', {
  accountUserId: text('account_user_id').primaryKey().references(() => users.id),
  value: text('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export const accountWhatsappSettings = sqliteTable('account_whatsapp_settings', {
  accountUserId: text('account_user_id').primaryKey().references(() => users.id),
  value: text('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

export const accountKitchenSchedules = sqliteTable('account_kitchen_schedules', {
  accountUserId: text('account_user_id').primaryKey().references(() => users.id),
  mode: text('mode', { enum: ['off', 'periods', 'all'] }).notNull().default('off'),
  lunchTime: text('lunch_time'),
  dinnerTime: text('dinner_time'),
  allTime: text('all_time'),
  language: text('language', { enum: ['en', 'zh', 'ms'] }).notNull().default('ms'),
  effectiveDate: text('effective_date').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
})

export const accountKitchenDeliveries = sqliteTable('account_kitchen_deliveries', {
  id: text('id').primaryKey(),
  accountUserId: text('account_user_id').notNull().references(() => users.id),
  reportDate: text('report_date').notNull(),
  period: text('period', { enum: ['lunch', 'dinner', 'all'] }).notNull(),
  status: text('status', { enum: ['sending', 'sent', 'failed', 'skipped'] }).notNull(),
  errorCategory: text('error_category'),
  orderCount: integer('order_count').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('account_kitchen_deliveries_slot_unique').on(table.accountUserId, table.reportDate, table.period),
  index('account_kitchen_deliveries_account_date_idx').on(table.accountUserId, table.reportDate),
])

export const accountOrderListSchedules = sqliteTable('account_order_list_schedules', {
  accountUserId: text('account_user_id').notNull().references(() => users.id),
  lunchTime: text('lunch_time'),
  dinnerTime: text('dinner_time'),
  effectiveDate: text('effective_date').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (table) => [
  primaryKey({ columns: [table.accountUserId, table.effectiveDate] }),
])

export const accountOrderListDeliveries = sqliteTable('account_order_list_deliveries', {
  id: text('id').primaryKey(),
  accountUserId: text('account_user_id').notNull().references(() => users.id),
  reportDate: text('report_date').notNull(),
  period: text('period', { enum: ['lunch', 'dinner'] }).notNull(),
  status: text('status', { enum: ['sending', 'sent', 'failed', 'skipped'] }).notNull(),
  errorCategory: text('error_category'),
  orderCount: integer('order_count').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('account_order_list_deliveries_slot_unique').on(table.accountUserId, table.reportDate, table.period),
  index('account_order_list_deliveries_account_date_idx').on(table.accountUserId, table.reportDate),
])

export const accountOrderListDeliveryOrders = sqliteTable('account_order_list_delivery_orders', {
  deliveryId: text('delivery_id').notNull().references(() => accountOrderListDeliveries.id, { onDelete: 'cascade' }),
  orderId: text('order_id').notNull().references(() => orders.id),
}, (table) => [
  primaryKey({ columns: [table.deliveryId, table.orderId] }),
])

// Server-side sessions. The cookie only ever carries an opaque random token;
// the DB stores a hash of it plus the currently authorized tenant context.
// activeTenantId is set only after a membership check (login / org switch)
// and is what every request's tenant resolver reads — never a client input.
export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  activeTenantId: text('active_tenant_id').references(() => tenants.id),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
}, (table) => [
  uniqueIndex('sessions_token_hash_unique').on(table.tokenHash),
  index('sessions_user_idx').on(table.userId),
])

// ---------------------------------------------------------------------------
// Products and customers
// ---------------------------------------------------------------------------

export const categories = sqliteTable('categories', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  branchId: text('branch_id').references(() => branches.id),
  regionId: text('region_id').references(() => regions.id),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  index('categories_tenant_idx').on(table.tenantId),
  index('categories_branch_idx').on(table.tenantId, table.branchId),
  index('categories_region_idx').on(table.tenantId, table.regionId),
])

export const products = sqliteTable('products', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  branchId: text('branch_id').references(() => branches.id),
  regionId: text('region_id').references(() => regions.id),
  categoryId: text('category_id').references(() => categories.id),
  name: text('name').notNull(),
  imageUrl: text('image_url'),
  // Money stored as integer sen (never floating point).
  priceSen: integer('price_sen').notNull(),
  addonConfig: text('addon_config', { mode: 'json' }),
  kitchenCategory: text('kitchen_category').$type<ProductKitchenCategory>(),
  isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(true),
  isAvailable: integer('is_available', { mode: 'boolean' }).notNull().default(true),
  serviceDate: text('service_date'),
  servicePeriod: text('service_period', { enum: ['lunch', 'dinner'] }),
  orderCutoffAt: integer('order_cutoff_at', { mode: 'timestamp' }),
  weeklyDay: integer('weekly_day'),
  weeklyCutoffTime: text('weekly_cutoff_time'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  index('products_tenant_idx').on(table.tenantId),
  index('products_branch_idx').on(table.tenantId, table.branchId),
  index('products_region_idx').on(table.tenantId, table.regionId),
  index('products_tenant_category_idx').on(table.tenantId, table.categoryId),
])

export const scheduledMealPrices = sqliteTable('scheduled_meal_prices', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id),
  productId: text('product_id').notNull().references(() => products.id),
  pricingRuleId: text('pricing_rule_id').notNull().references(() => pricingRules.id),
  priceSen: integer('price_sen').notNull(),
}, (table) => [
  uniqueIndex('scheduled_meal_prices_product_rule_unique').on(table.productId, table.pricingRuleId),
  index('scheduled_meal_prices_tenant_idx').on(table.tenantId),
  index('scheduled_meal_prices_rule_idx').on(table.pricingRuleId),
])

export const productImages = sqliteTable('product_images', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  r2Key: text('r2_key').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
}, (table) => [
  index('product_images_tenant_idx').on(table.tenantId),
  index('product_images_product_idx').on(table.productId),
])

export const customers = sqliteTable('customers', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  index('customers_tenant_idx').on(table.tenantId),
  index('customers_tenant_phone_idx').on(table.tenantId, table.phone),
])

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  branchId: text('branch_id').references(() => branches.id),
  orderNumber: text('order_number').notNull(),
  status: text('status', {
    enum: ['pending', 'confirmed', 'preparing', 'completed', 'cancelled'],
  })
    .notNull()
    .default('pending'),
  customerId: text('customer_id')
    .notNull()
    .references(() => customers.id),
  remark: text('remark'),
  paymentReceiptKey: text('payment_receipt_key'),
  paymentReceiptContentType: text('payment_receipt_content_type'),
  paymentReceiptUploadedAt: integer('payment_receipt_uploaded_at', { mode: 'timestamp' }),
  paymentReceiptCleanupStatus: text('payment_receipt_cleanup_status', { enum: ['active', 'deleted'] }).notNull().default('active'),
  paymentReceiptDeletedAt: integer('payment_receipt_deleted_at', { mode: 'timestamp' }),
  deliveryFeeSenSnapshot: integer('delivery_fee_sen_snapshot').notNull().default(0),
  pricingRuleNameSnapshot: text('pricing_rule_name_snapshot'),
  totalSen: integer('total_sen').notNull(),
  // Protects against duplicate submission from the storefront (e.g. double
  // click / retry). Unique per tenant, supplied by the client at creation
  // time and ignored on retry if a matching order already exists.
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('orders_tenant_order_number_unique').on(table.tenantId, table.orderNumber),
  uniqueIndex('orders_tenant_idempotency_unique').on(table.tenantId, table.idempotencyKey),
  index('orders_tenant_status_created_idx').on(table.tenantId, table.status, table.createdAt),
  index('orders_branch_status_created_idx').on(table.tenantId, table.branchId, table.status, table.createdAt),
])

export const orderItems = sqliteTable('order_items', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  orderId: text('order_id')
    .notNull()
    .references(() => orders.id),
  // Snapshots taken at order-creation time. Later edits to the product
  // (name, price, options) must never retroactively change past orders.
  productNameSnapshot: text('product_name_snapshot').notNull(),
  kitchenCategorySnapshot: text('kitchen_category_snapshot').$type<ProductKitchenCategory>(),
  preparationDateSnapshot: text('preparation_date_snapshot'),
  preparationPeriodSnapshot: text('preparation_period_snapshot', { enum: ['lunch', 'dinner'] }),
  unitPriceSenSnapshot: integer('unit_price_sen_snapshot').notNull(),
  quantity: integer('quantity').notNull(),
  optionsSnapshot: text('options_snapshot', { mode: 'json' }).$type<Array<{
    groupId: string
    groupName: string
    options: Array<{ optionId: string; optionName: string; quantity: number; unitPriceSen: number; kitchenCategory?: AddonKitchenCategory }>
  }> | null>(),
  serviceDateSnapshot: text('service_date_snapshot'),
  servicePeriodSnapshot: text('service_period_snapshot', { enum: ['lunch', 'dinner'] }),
  pricingRuleNameSnapshot: text('pricing_rule_name_snapshot'),
}, (table) => [
  index('order_items_tenant_idx').on(table.tenantId),
  index('order_items_order_idx').on(table.orderId),
  index('order_items_tenant_preparation_date_idx').on(table.tenantId, table.preparationDateSnapshot),
])

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const notificationJobs = sqliteTable('notification_jobs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  orderId: text('order_id')
    .notNull()
    .references(() => orders.id),
  status: text('status', {
    enum: ['pending', 'processing', 'sent', 'retry_scheduled', 'failed', 'cancelled'],
  })
    .notNull()
    .default('pending'),
  attemptCount: integer('attempt_count').notNull().default(0),
  lastAttemptAt: integer('last_attempt_at', { mode: 'timestamp' }),
  nextRetryAt: integer('next_retry_at', { mode: 'timestamp' }),
  errorCategory: text('error_category'),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  uniqueIndex('notification_jobs_tenant_idempotency_unique').on(table.tenantId, table.idempotencyKey),
  index('notification_jobs_tenant_status_idx').on(table.tenantId, table.status),
  index('notification_jobs_next_retry_idx').on(table.status, table.nextRetryAt),
])

export const notificationAttempts = sqliteTable('notification_attempts', {
  id: text('id').primaryKey(),
  jobId: text('job_id')
    .notNull()
    .references(() => notificationJobs.id),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  attemptedAt: integer('attempted_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  result: text('result', { enum: ['success', 'failure'] }).notNull(),
  errorCategory: text('error_category'),
}, (table) => [
  index('notification_attempts_tenant_idx').on(table.tenantId),
  index('notification_attempts_job_idx').on(table.jobId),
])

// ---------------------------------------------------------------------------
// Auditing
// ---------------------------------------------------------------------------

export const auditLogs = sqliteTable('audit_logs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: text('user_id').references(() => users.id),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, (table) => [
  index('audit_logs_tenant_created_idx').on(table.tenantId, table.createdAt),
])
