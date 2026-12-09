-- Run once on the live database if it was set up with vector(1536). The course embed model returns 1024 numbers.
-- Deletes any indexed chunks (re-read files from the Deck page afterwards).
begin;
delete from public.doc_chunks;
alter table public.doc_chunks alter column embedding type vector(1024);
drop function if exists public.match_doc_chunks(vector, integer, jsonb);
create or replace function public.match_doc_chunks(query_embedding vector(1024), match_count integer default 5, filter jsonb default '{}')
returns table (id bigint, content text, metadata jsonb, similarity double precision)
language sql stable set search_path = public as $$
  select c.id, c.content, c.metadata, 1 - (c.embedding <=> query_embedding) as similarity
  from public.doc_chunks c
  where c.society_id = nullif(filter ->> 'society_id', '')::uuid and c.metadata @> filter
  order by c.embedding <=> query_embedding limit match_count;
$$;
commit;
