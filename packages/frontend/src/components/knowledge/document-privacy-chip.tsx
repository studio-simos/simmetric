// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ChatPrivacyBadge } from "@/components/chat/chat-privacy-badge";
import { useDocumentPrivacy } from "@/queries/use-request-privacy";

/**
 * The privacy verdict of one RAG document's requests. Decorative: while the
 * log loads, on a read error or on an unreadable payload it renders nothing —
 * the admin privacy ledger is the diagnostic surface.
 */
export function DocumentPrivacyChip({ documentId }: { documentId: string }) {
  const { data } = useDocumentPrivacy(documentId);
  if (!data || data.counted === 0) return null;
  return <ChatPrivacyBadge privacy={data} />;
}
