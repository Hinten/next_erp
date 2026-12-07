'use client';

import { useParams } from 'next/navigation';
import { TikTokAccountForm } from '../_components/TikTokAccountForm';

export default function ContaTikTokPage() {
  const { id } = useParams<{ id: string }>();
  return <TikTokAccountForm id={id} />;
}
