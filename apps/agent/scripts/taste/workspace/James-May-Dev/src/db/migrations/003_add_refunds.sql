-- Refunds against an order. One order can have several partial refunds.
create table refunds (
  id text primary key,
  order_id text not null references orders(id),
  amount_minor integer not null,
  reason text,
  created_at timestamptz not null default now()
);
