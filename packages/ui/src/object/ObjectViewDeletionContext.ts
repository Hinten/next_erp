'use client';

import { createContext } from 'react';

export const ObjectViewDeletionContext = createContext<(() => boolean) | null>(null);
