CREATE TABLE public.project_audit_log (
  project_id uuid NOT NULL,
  sequence integer NOT NULL,
  actor_address text,
  action text NOT NULL,
  metadata_json text NOT NULL,
  tx_hash text,
  ledger bigint,
  event_id text UNIQUE,
  prev_hash text,
  entry_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, sequence)
);

CREATE TABLE public.project_audit_heads (
  project_id uuid PRIMARY KEY,
  sequence integer NOT NULL,
  entry_hash text NOT NULL
);

-- Access is mediated by the backend's participant check.
ALTER TABLE public.project_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_audit_heads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.project_audit_log, public.project_audit_heads FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON public.project_audit_log, public.project_audit_heads FROM %I', api_role);
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION public.append_project_audit(
  project uuid, actor text, action_name text, metadata jsonb,
  transaction_hash text DEFAULT NULL, ledger_number bigint DEFAULT NULL, indexed_event text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  previous public.project_audit_heads%ROWTYPE;
  next_sequence integer;
  canonical_metadata text := metadata::text;
  created timestamptz := date_trunc('milliseconds', clock_timestamp());
  item text;
  payload text := '';
  hash text;
BEGIN
  -- A dedicated lock namespace serializes appends even for newly created chains.
  PERFORM pg_advisory_xact_lock(hashtextextended('trustpay.audit:' || project::text, 0));
  IF indexed_event IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.project_audit_log WHERE event_id = indexed_event
  ) THEN RETURN; END IF;
  SELECT * INTO previous FROM public.project_audit_heads WHERE project_id = project;
  next_sequence := coalesce(previous.sequence, 0) + 1;

  FOREACH item IN ARRAY ARRAY[
    project::text, next_sequence::text, previous.entry_hash, action_name,
    canonical_metadata, transaction_hash, actor, ledger_number::text, indexed_event,
    ((extract(epoch FROM created) * 1000)::bigint)::text
  ] LOOP
    payload := payload || CASE WHEN item IS NULL THEN '-1:' ELSE octet_length(item)::text || ':' || item END;
  END LOOP;
  hash := encode(sha256(convert_to(payload, 'UTF8')), 'hex');

  INSERT INTO public.project_audit_log (
    project_id, sequence, actor_address, action, metadata_json, tx_hash,
    ledger, event_id, prev_hash, entry_hash, created_at
  ) VALUES (
    project, next_sequence, actor, action_name, canonical_metadata, transaction_hash,
    ledger_number, indexed_event, previous.entry_hash, hash, created
  );
  INSERT INTO public.project_audit_heads VALUES (project, next_sequence, hash)
  ON CONFLICT (project_id) DO UPDATE SET sequence = EXCLUDED.sequence, entry_hash = EXCLUDED.entry_hash;
END;
$$;
REVOKE ALL ON FUNCTION public.append_project_audit(uuid, text, text, jsonb, text, bigint, text) FROM PUBLIC;

CREATE FUNCTION public.audit_project_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  row_data jsonb := to_jsonb(NEW);
  project uuid := coalesce(row_data->>'project_id', row_data->>'id')::uuid;
  actor text;
  actor_id uuid;
  metadata jsonb;
  action_name text := TG_TABLE_NAME || '.' || lower(TG_OP);
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(OLD) = row_data THEN RETURN NEW; END IF;
  -- Limit public metadata to lifecycle signals. Never expose messages, URLs, or negotiation terms.
  metadata := jsonb_strip_nulls(jsonb_build_object(
    'recordId', row_data->'id', 'status', row_data->'status',
    'milestoneIndex', row_data->'milestone_index',
    'negotiationStatus', row_data->'negotiation_status'
  ));
  IF TG_TABLE_NAME = 'projects' AND TG_OP = 'INSERT' THEN
    actor_id := (row_data->>'client_id')::uuid;
  ELSIF TG_TABLE_NAME = 'proposals' THEN
    IF TG_OP = 'INSERT' THEN actor := row_data->>'freelancer_address'; END IF;
  ELSIF TG_TABLE_NAME = 'disputes' THEN
    IF TG_OP = 'INSERT' THEN actor := row_data->>'raised_by';
    ELSIF row_data->>'resolved_by' <> 'on-chain' THEN actor := row_data->>'resolved_by'; END IF;
  ELSIF TG_TABLE_NAME = 'dispute_evidence' THEN
    SELECT project_id INTO project FROM public.disputes WHERE id = (row_data->>'dispute_id')::uuid;
    actor := row_data->>'submitted_by';
  ELSIF row_data->>'status' = 'submitted' THEN
    SELECT freelancer_id INTO actor_id FROM public.projects WHERE id = project;
  ELSIF row_data->>'status' IN ('approved', 'in_revision') THEN
    SELECT client_id INTO actor_id FROM public.projects WHERE id = project;
  END IF;
  IF actor_id IS NOT NULL THEN
    SELECT stellar_address INTO actor FROM public.users WHERE id = actor_id;
  END IF;
  PERFORM public.append_project_audit(project, actor, action_name, metadata);
  RETURN NEW;
END;
$$;

CREATE TRIGGER audit_projects AFTER INSERT OR UPDATE ON public.projects
FOR EACH ROW EXECUTE FUNCTION public.audit_project_mutation();
CREATE TRIGGER audit_milestones AFTER INSERT OR UPDATE ON public.milestones
FOR EACH ROW EXECUTE FUNCTION public.audit_project_mutation();
CREATE TRIGGER audit_proposals AFTER INSERT OR UPDATE ON public.proposals
FOR EACH ROW EXECUTE FUNCTION public.audit_project_mutation();
CREATE TRIGGER audit_disputes AFTER INSERT OR UPDATE ON public.disputes
FOR EACH ROW EXECUTE FUNCTION public.audit_project_mutation();
CREATE TRIGGER audit_dispute_evidence AFTER INSERT OR UPDATE ON public.dispute_evidence
FOR EACH ROW EXECUTE FUNCTION public.audit_project_mutation();
