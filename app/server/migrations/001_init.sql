-- Times are milliseconds since 1970, kept as float8 so every driver returns a plain number.
create table accounts (
  id text primary key,
  role text not null check (role in ('patient','clinic','pharmacy','scan','admin')),
  status text not null check (status in ('invited','active','suspended')),
  name text,                    -- partners and admin only. A patient's name is inside the encrypted profile.
  area text,
  phone_hash text unique,       -- keyed hash, patients only
  data_key bytea,               -- the patient's own record key, wrapped with the master key
  pass_hash text,
  invite_hash text,
  invite_expires float8,
  failed int not null default 0,
  locked_until float8 not null default 0,
  created float8 not null
);
create table sessions (
  token_hash text primary key,
  account_id text not null references accounts(id) on delete cascade,
  created float8 not null,
  expires float8 not null
);
create table otps (
  id bigint generated always as identity primary key,
  phone_hash text not null,
  code_hash text not null,
  attempts int not null default 0,
  used boolean not null default false,
  created float8 not null,
  expires float8 not null
);
create index on otps (phone_hash, created);
create table records (
  rid text primary key,
  ts float8 not null,
  kind text not null,
  patient_id text not null references accounts(id),
  clinic_id text references accounts(id),
  ref text references records(rid),
  visit text references records(rid),
  meta jsonb not null default '{}',   -- workflow state only, never medical content
  data bytea not null                 -- encrypted with the patient's key
);
create index on records (patient_id, ts);
create index on records (ref);
create table access (
  rid text not null references records(rid) on delete cascade,
  account_id text not null references accounts(id),
  primary key (rid, account_id)
);
create index on access (account_id);
create table appointments (
  rid text primary key references records(rid) on delete cascade,
  clinic_id text not null references accounts(id),
  patient_id text not null references accounts(id),
  date text not null,
  token int not null,
  state text not null check (state in ('waiting','in','done','missed','cancelled')),
  unique (clinic_id, date, token)
);
create unique index one_live_booking on appointments (clinic_id, patient_id, date) where state in ('waiting','in');
create table queue_days (
  clinic_id text not null references accounts(id),
  date text not null,
  last_token int not null,
  primary key (clinic_id, date)
);
create table files (
  id text primary key,
  rid text not null references records(rid) on delete cascade,
  mime text not null,
  data bytea not null                 -- encrypted with the patient's key
);
create table caregivers (
  patient_id text not null references accounts(id),
  caregiver_id text not null references accounts(id),
  rel text not null,
  since float8 not null,
  primary key (patient_id, caregiver_id)
);
create index on caregivers (caregiver_id);
create table requests (
  id text primary key,
  ts float8 not null,
  from_id text not null references accounts(id),
  patient_id text not null references accounts(id),
  scope text not null check (scope in ('history','rx','tests')),
  status text not null check (status in ('pending','approved','declined')),
  done float8,
  n int
);
create unique index one_pending_request on requests (from_id, patient_id) where status = 'pending';
create index on requests (patient_id);
create table alerts (
  id text primary key,
  ts float8 not null,
  patient_id text not null references accounts(id),
  from_id text not null references accounts(id),
  reason text not null
);
create table alert_acks (
  alert_id text not null references alerts(id) on delete cascade,
  account_id text not null references accounts(id),
  primary key (alert_id, account_id)
);
create table activity (
  id bigint generated always as identity primary key,
  ts float8 not null,
  actor text not null,
  text text not null,
  patient_id text                     -- for access audits. Never shown to the administrator.
);
create table settings (k text primary key, v jsonb not null);
insert into settings values
  ('announce','""'), ('selfReg','true'), ('avgMin','10'),
  ('open','{"patient":true,"clinic":true,"pharmacy":true,"scan":true}');
