import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { db } from '@/config/firebase';
import {
  collection,
  query,
  getDocs,
  doc,
  updateDoc,
  orderBy,
  Timestamp,
} from 'firebase/firestore';
import { useAuthStore } from '@/stores/authStore';

export interface FranchiseLead {
  id: string;
  applicantName: string;
  phone: string;
  email?: string;
  city: string;
  /** Optional: a lead captured by the customer form carries only name/phone/city/message. */
  investmentBudget?: '25L-50L' | '50L-1Cr' | '1Cr+';
  commercialSpace?: 'owned' | 'rented' | 'searching';
  spaceAreaSqFt?: number;
  foodExperienceYears?: number;
  preferredLocation?: string;
  notes?: string;
  status: 'new' | 'contacted' | 'site_visit' | 'approved' | 'rejected';
  createdAt: any;
  updatedAt: any;
}

/**
 * One mapping for BOTH collections this hook can meet in the wild: the
 * customer form writes `franchise_leads` ({name, phone, city, message}), the
 * legacy Partner seed used `franchise_inquiries` ({applicantName, email,
 * investmentBudget, ...}). A missing band stays absent (the pipeline says
 * "Not provided") instead of being invented.
 */
export function mapFranchiseLead(id: string, raw: unknown): FranchiseLead {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const asText = (value: unknown): string =>
    typeof value === 'string' ? value.trim() : '';
  const status = ['new', 'contacted', 'site_visit', 'approved', 'rejected'].includes(
    String(data.status ?? ''),
  )
    ? (data.status as FranchiseLead['status'])
    : 'new';
  const investmentBudget = ['25L-50L', '50L-1Cr', '1Cr+'].includes(
    String(data.investmentBudget ?? ''),
  )
    ? (data.investmentBudget as FranchiseLead['investmentBudget'])
    : undefined;
  const commercialSpace = ['owned', 'rented', 'searching'].includes(
    String(data.commercialSpace ?? ''),
  )
    ? (data.commercialSpace as FranchiseLead['commercialSpace'])
    : undefined;
  return {
    id,
    applicantName: asText(data.applicantName) || asText(data.name),
    phone: asText(data.phone),
    email: asText(data.email) || undefined,
    city: asText(data.city),
    investmentBudget,
    commercialSpace,
    spaceAreaSqFt: typeof data.spaceAreaSqFt === 'number' ? data.spaceAreaSqFt : undefined,
    foodExperienceYears:
      typeof data.foodExperienceYears === 'number' ? data.foodExperienceYears : undefined,
    preferredLocation: asText(data.preferredLocation) || undefined,
    notes: asText(data.notes) || asText(data.message) || undefined,
    status,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

export function useFranchiseLeads() {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();

  const { data: leads = [], isLoading, error } = useQuery<FranchiseLead[]>({
    queryKey: ['franchise_leads'],
    queryFn: async () => {
      try {
        const q = query(collection(db, 'franchise_leads'), orderBy('createdAt', 'desc'));
        const snap = await getDocs(q);
        if (!snap.empty) {
          return snap.docs.map((d) => mapFranchiseLead(d.id, d.data()));
        }
      } catch (err) {
        // A denied or failed read must never masquerade as "no leads". The
        // pipeline renders an honest error for the allowed roles
        // (brand_owner/developer); DEV seed data below is only for a
        // genuinely empty collection, never for a rejection.
        throw err;
      }

      // Rich seed franchise applications — DEV-ONLY. These carry
      // realistic-looking names/phones/emails; in prod an empty or
      // denied collection must show empty, never fake leads staff
      // might call or email.
      if (!import.meta.env.DEV) return [];
      return [
        {
          id: 'lead_mum_01',
          applicantName: 'Vikram Singhania',
          phone: '+91 98201 55432',
          email: 'vikram.singhania@gmail.com',
          city: 'Mumbai',
          investmentBudget: '50L-1Cr',
          commercialSpace: 'owned',
          spaceAreaSqFt: 1200,
          foodExperienceYears: 6,
          preferredLocation: 'Linking Road, Bandra West',
          notes: 'High footfall prime ground floor commercial property. Ready for immediate fit-out.',
          status: 'approved',
          createdAt: Timestamp.fromMillis(Date.now() - 2 * 24 * 60 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 2 * 24 * 60 * 60 * 1000),
        },
        {
          id: 'lead_pune_02',
          applicantName: 'Ananya Deshmukh',
          phone: '+91 97654 88123',
          email: 'ananya.deshmukh@outlook.com',
          city: 'Pune',
          investmentBudget: '25L-50L',
          commercialSpace: 'rented',
          spaceAreaSqFt: 850,
          foodExperienceYears: 3,
          preferredLocation: 'FC Road / Koregaon Park',
          notes: 'Experienced QSR franchisee. Seeking master franchise rights for Pune West.',
          status: 'site_visit',
          createdAt: Timestamp.fromMillis(Date.now() - 4 * 24 * 60 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 4 * 24 * 60 * 60 * 1000),
        },
        {
          id: 'lead_raj_03',
          applicantName: 'Hardik Jadeja',
          phone: '+91 94280 11987',
          email: 'hardik.jadeja@yahoo.com',
          city: 'Rajkot',
          investmentBudget: '25L-50L',
          commercialSpace: 'searching',
          spaceAreaSqFt: 600,
          foodExperienceYears: 0,
          preferredLocation: 'Kalawad Road',
          notes: 'First-time entrepreneur with strong local retail capital.',
          status: 'contacted',
          createdAt: Timestamp.fromMillis(Date.now() - 6 * 24 * 60 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 6 * 24 * 60 * 60 * 1000),
        },
        {
          id: 'lead_vdr_04',
          applicantName: 'Mehul Trivedi',
          phone: '+91 98980 44321',
          email: 'mehul.trivedi@rediffmail.com',
          city: 'Vadodara',
          investmentBudget: '50L-1Cr',
          commercialSpace: 'owned',
          spaceAreaSqFt: 1100,
          foodExperienceYears: 8,
          preferredLocation: 'Alkapuri Main Street',
          notes: 'Existing restaurant operator converting to pure veg burger franchise.',
          status: 'new',
          createdAt: Timestamp.fromMillis(Date.now() - 12 * 60 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 12 * 60 * 60 * 1000),
        },
      ];
    },
    enabled: !!user,
  });

  const updateLeadStatus = useMutation({
    mutationFn: async ({
      leadId,
      status,
      notes,
    }: {
      leadId: string;
      status: FranchiseLead['status'];
      notes?: string;
    }) => {
      try {
        // The customer form writes `franchise_leads`; the staff status change
        // must land on the SAME document the pipeline just read.
        const docRef = doc(db, 'franchise_leads', leadId);
        const updatePayload: Record<string, any> = {
          status,
          updatedAt: Timestamp.now(),
        };
        if (notes) updatePayload.notes = notes;
        await updateDoc(docRef, updatePayload);
      } catch (err) {
        if (import.meta.env.DEV) {
          console.warn('Lead status write failed (dev):', err);
        }
        // Never resolve a failed write: the pipeline wires an onError toast
        // and must be able to surface the rejection. Swallowing it here left
        // the status select snapping back with no feedback.
        throw err;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['franchise_leads'] });
    },
  });

  // No createLead: franchise inquiries are created by the customer app's
  // public form (server-side), never from this staff dashboard. The old
  // unused mutation wrote client-side addDoc docs with no caller.

  return { leads, isLoading, error, updateLeadStatus };
}
