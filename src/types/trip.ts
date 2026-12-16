/**
 * Canonical TypeScript domain models for Light Trip Plan (M4 progressive TypeScript foundation).
 */

export type MemberRole = 'owner' | 'editor' | 'viewer';

export interface TripMemberProfile {
  name: string;
  email?: string;
  userId?: string;
  role?: MemberRole;
  avatarUrl?: string;
}

export interface Trip {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  baseCurrency: string;
  budget: number;
  status: 'planning' | 'ongoing' | 'completed' | 'archived';
  syncChannel?: string;
  isShared?: boolean;
  members?: string[];
  memberProfiles?: TripMemberProfile[];
  createdAt?: number;
  updatedAt?: number;
}

export interface DayPlan {
  id: string;
  tripId: string;
  dayIndex: number;
  date: string;
  theme?: string;
  notes?: string;
  updatedAt?: number;
}

export interface PlaceItem {
  id: string;
  tripId: string;
  dayPlanId: string | null;
  name: string;
  category?: string;
  lat?: number | null;
  lng?: number | null;
  address?: string;
  startTime?: string;
  durationMinutes?: number;
  notes?: string;
  members?: string[];
  linkedReservationIds?: string[];
  linkedMediaIds?: string[];
  orderIndex?: number;
  updatedAt?: number;
}

export interface ExpensePayer {
  userId: string;
  amount: number;
}

export interface Expense {
  id: string;
  tripId: string;
  title: string;
  category: string;
  amount: number;
  currency: string;
  rateToTripBase: number;
  baseCurrency: string;
  baseAmount: number;
  paidBy: string;
  payers?: ExpensePayer[];
  participants: string[];
  shares: Record<string, number>;
  settled: boolean;
  date?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface CollabItem {
  id: string;
  tripId: string;
  kind: 'note' | 'link' | 'poll' | 'next';
  title: string;
  detail: string;
  votes: number;
  done: boolean;
  createdAt: number;
}

export interface JournalEntry {
  id: string;
  tripId: string;
  date: string;
  title: string;
  bodyMarkdown?: string;
  mood?: string;
  photos?: Array<{ id: string; url?: string; r2MediaId?: string; caption?: string }>;
  createdAt?: number;
  updatedAt?: number;
}
