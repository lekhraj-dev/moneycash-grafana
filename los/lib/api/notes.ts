import { authorizedLosRequest } from './_shared';

export type EntityNoteType = 'LEAD' | 'APPLICATION' | 'LOAN';

export type EntityNoteScope = 'leads' | 'applications' | 'loans';

export type EntityNoteItem = {
  uuid: string;
  entityType: EntityNoteType;
  entityUuid: string;
  note: string;
  createdAt: string;
  createdBy: { id: string; fullName: string; email: string };
};

export type EntityNotesListResult = {
  items: EntityNoteItem[];
};

function notesPath(scope: EntityNoteScope, uuid: string): string {
  return `/${scope}/${encodeURIComponent(uuid)}/notes`;
}

export async function listEntityNotes(
  token: string,
  scope: EntityNoteScope,
  uuid: string,
): Promise<EntityNotesListResult> {
  return authorizedLosRequest(
    token,
    notesPath(scope, uuid),
    { method: 'GET' },
    'Failed to load notes.',
  );
}

export async function createEntityNote(
  token: string,
  scope: EntityNoteScope,
  uuid: string,
  note: string,
): Promise<EntityNoteItem> {
  return authorizedLosRequest(
    token,
    notesPath(scope, uuid),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    },
    'Failed to add note.',
  );
}
