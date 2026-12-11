import { relations } from 'drizzle-orm';
import {
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const cloudUsers = pgTable('cloud_users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const workspaceSnapshots = pgTable('workspace_snapshots', {
  id: serial('id').primaryKey(),
  snapshotKey: text('snapshot_key').notNull().unique(),
  userId: integer('user_id').references(() => cloudUsers.id, { onDelete: 'set null' }),
  totalRows: integer('total_rows').notNull().default(0),
  chunksJson: text('chunks_json').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const ucBudgetHeadsPg = pgTable('uc_budget_heads_pg', {
  id: serial('id').primaryKey(),
  externalId: text('external_id').notNull().unique(),
  organizationId: text('organization_id').notNull(),
  userId: integer('user_id').references(() => cloudUsers.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  ucCategory: text('uc_category').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const financeEntries = pgTable('finance_entries', {
  id: serial('id').primaryKey(),
  externalId: text('external_id').notNull().unique(),
  organizationId: text('organization_id').notNull(),
  userId: integer('user_id').references(() => cloudUsers.id, { onDelete: 'set null' }),
  entryType: text('entry_type').notNull(), // EXPENDITURE | FUND_GRANT | INCOME
  projectId: text('project_id').notNull(),
  grantId: text('grant_id'),
  ucCategory: text('uc_category'),
  budgetHead: text('budget_head').notNull(),
  voucherNumber: text('voucher_number'),
  transactionDate: text('transaction_date').notNull(), // YYYY-MM-DD
  amount: doublePrecision('amount').notNull(),
  paymentMode: text('payment_mode'),
  vendorOrDonor: text('vendor_or_donor'),
  status: text('status').notNull().default('SUBMITTED'),
  remarks: text('remarks'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const cloudUsersRelations = relations(cloudUsers, ({ many }) => ({
  snapshots: many(workspaceSnapshots),
  ucBudgetHeads: many(ucBudgetHeadsPg),
  financeEntries: many(financeEntries),
}));

export const workspaceSnapshotsRelations = relations(workspaceSnapshots, ({ one }) => ({
  owner: one(cloudUsers, {
    fields: [workspaceSnapshots.userId],
    references: [cloudUsers.id],
  }),
}));

export const ucBudgetHeadsPgRelations = relations(ucBudgetHeadsPg, ({ one }) => ({
  owner: one(cloudUsers, {
    fields: [ucBudgetHeadsPg.userId],
    references: [cloudUsers.id],
  }),
}));

export const financeEntriesRelations = relations(financeEntries, ({ one }) => ({
  owner: one(cloudUsers, {
    fields: [financeEntries.userId],
    references: [cloudUsers.id],
  }),
}));
