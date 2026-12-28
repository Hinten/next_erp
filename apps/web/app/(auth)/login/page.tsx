'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FirebaseError } from 'firebase/app';
import { signInWithEmailAndPassword } from 'firebase/auth';
import {
  Alert,
  Anchor,
  Button,
  Center,
  Loader,
  Paper,
  PasswordInput,
  Stack,
  TextInput,
  Title,
} from '@mantine/core';
import { mensagemErroLogin } from '@/lib/auth/authErrorMessage';
import { useAuth } from '@/lib/auth/useAuth';
import { getFirebaseAuth } from '@/lib/firebase/client';
import { LegalLinks } from './LegalLinks';

function resolveLoginDestination(search: string, origin: string): string {
  const next = new URLSearchParams(search).get('next');
  if (!next?.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {
    return '/inicio';
  }

  const destination = URL.canParse(next, origin) ? new URL(next, origin) : null;
  if (!destination || destination.origin !== origin || destination.pathname.startsWith('//')) {
    return '/inicio';
  }

  const pathname = destination.pathname.replace(/\/+$/, '');
  if (pathname === '' || pathname === '/login' || pathname === '/recuperar') {
    return '/inicio';
  }

  return `${destination.pathname}${destination.search}${destination.hash}`;
}

export default function LoginPage() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (loading || !user) return;
    const { search, origin } = window.location;
    router.replace(resolveLoginDestination(search, origin));
  }, [loading, user, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading || user || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      // Keep the form pending until the auth provider confirms the session.
      await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
    } catch (err) {
      setSubmitting(false);
      if (err instanceof FirebaseError) {
        // Fixed copy keyed on the code — never the SDK's own message.
        setError(mensagemErroLogin(err.code));
      } else {
        throw err;
      }
    }
  }

  if (user) {
    return (
      <Center h="100vh">
        <Loader />
      </Center>
    );
  }

  return (
    <Center h="100vh" px="md">
      <Paper p="xl" radius="md" shadow="sm" withBorder maw={400} w="100%">
        <Title order={2} mb="lg" ta="center">
          Delfrance
        </Title>
        <form onSubmit={handleSubmit}>
          <Stack>
            <TextInput
              label="E-mail"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
            <PasswordInput
              label="Senha"
              required
              value={password}
              onChange={(e) => setPassword(e.currentTarget.value)}
            />
            {error && <Alert color="red">{error}</Alert>}
            <Button type="submit" disabled={loading} loading={submitting} fullWidth>
              Entrar
            </Button>
            <Anchor href="/recuperar" ta="center" size="sm">
              Esqueci minha senha
            </Anchor>
          </Stack>
        </form>
        <LegalLinks />
      </Paper>
    </Center>
  );
}
