-- Notes for the blender operator, kept on the mix. They are instructions for making it, not part of
-- the recipe, so changing them does not send an approved mix back to draft.
alter table mixmaker.mixes add column if not exists blender_notes text not null default '';
