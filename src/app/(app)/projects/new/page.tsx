import { redirect } from 'next/navigation';
import { DEFAULT_BU_SLUG } from '@/lib/bu';

/** Phase 1 URL → Default BU equivalent (P2 §8.1). */
export default function LegacyNewProject() {
  redirect(`/bu/${DEFAULT_BU_SLUG}/projects/new`);
}
