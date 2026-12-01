import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { User, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  BellRing,
  Lock,
  Search,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { BARBERS } from '../data/barbershop';
import {
  ADMIN_EMAIL,
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isAdminUser,
} from '../firebase';
import { playNewBookingChime, unlockAudioContext } from '../lib/soundAlert';

type AppointmentStatus = 'confirmada' | 'completada' | 'cancelada';

interface AppointmentRecord {
  id: string;
  userId: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  serviceId: string;
  serviceName: string;
  servicePrice: number;
  serviceDuration: number;
  barberId: string;
  barberName: string;
  date: string;
  time: string;
  slotId: string;
  notes: string;
  status: AppointmentStatus;
}

interface NewBookingAlert {
  id: string;
  clientName: string;
  serviceName: string;
  barberName: string;
  date: string;
  time: string;
  isTest?: boolean;
}

interface AdminPageProps {
  user: User | null;
  authReady: boolean;
  adminToken: string | null;
  onSetAdminToken: (token: string | null) => void;
  onNavigateHome: () => void;
}

const STATUS_META: Record<
  AppointmentStatus,
  { label: string; textClass: string; dotClass: string }
> = {
  confirmada: {
    label: 'Confirmada',
    textClass: 'text-[#8C5E23]',
    dotClass: 'bg-[#8C5E23]',
  },
  completada: {
    label: 'Completada',
    textClass: 'text-emerald-700',
    dotClass: 'bg-emerald-600',
  },
  cancelada: {
    label: 'Cancelada',
    textClass: 'text-stone-500',
    dotClass: 'bg-stone-400',
  },
};

export function AdminPage({
  user,
  authReady,
  adminToken,
  onSetAdminToken,
  onNavigateHome,
}: AdminPageProps) {
  // Server-side password gate state
  const [statusLoading, setStatusLoading] = useState<boolean>(!adminToken);
  const [passcodeConfigured, setPasscodeConfigured] = useState<boolean>(true);
  const [passwordInput, setPasswordInput] = useState<string>('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState<string>('');
  const [authError, setAuthError] = useState<string>('');
  const [authSubmitting, setAuthSubmitting] = useState<boolean>(false);

  // Real-time Firestore state
  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [loadingData, setLoadingData] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [liveAlert, setLiveAlert] = useState<NewBookingAlert | null>(null);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [highlightedIds, setHighlightedIds] = useState<Set<string>>(new Set());

  // Filters & mutations
  const [statusFilter, setStatusFilter] = useState<'todas' | AppointmentStatus>('todas');
  const [barberFilter, setBarberFilter] = useState<string>('todos');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [busyId, setBusyId] = useState<string>('');
  const [mutationError, setMutationError] = useState<string>('');
  const [asyncBoundaryError, setAsyncBoundaryError] = useState<Error | null>(null);

  const knownIdsRef = useRef<Set<string>>(new Set());
  const isInitialLoadRef = useRef<boolean>(true);
  const soundEnabledRef = useRef<boolean>(soundEnabled);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  if (asyncBoundaryError) {
    throw asyncBoundaryError;
  }

  const isFirebaseAdmin = isAdminUser(user?.email, user?.emailVerified);

  // Check server passcode status or verify existing in-memory Bearer token
  useEffect(() => {
    let cancelled = false;

    async function checkAuth() {
      if (adminToken) {
        try {
          const res = await fetch('/api/admin/session', {
            headers: { Authorization: `Bearer ${adminToken}` },
          });
          if (!res.ok && !cancelled) {
            onSetAdminToken(null);
          }
        } catch {
          // Keep current token on transient network error
        } finally {
          if (!cancelled) setStatusLoading(false);
        }
        return;
      }

      setStatusLoading(true);
      try {
        const res = await fetch('/api/admin/status');
        if (res.ok && !cancelled) {
          const data = (await res.json()) as { configured: boolean };
          setPasscodeConfigured(Boolean(data.configured));
        }
      } catch {
        if (!cancelled) {
          setAuthError('No se pudo conectar con el servidor de autenticación.');
        }
      } finally {
        if (!cancelled) setStatusLoading(false);
      }
    }

    checkAuth();
    return () => {
      cancelled = true;
    };
  }, [adminToken, onSetAdminToken]);

  // Attach real-time Firestore onSnapshot when BOTH server passcode and verified admin Firebase session are active
  useEffect(() => {
    if (!adminToken || !authReady || !isFirebaseAdmin) {
      setAppointments([]);
      knownIdsRef.current = new Set();
      isInitialLoadRef.current = true;
      return;
    }

    setLoadingData(true);
    const q = collection(db, 'appointments');

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const nextList: AppointmentRecord[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Omit<AppointmentRecord, 'id'>;
          nextList.push({ id: docSnap.id, ...data });
        });

        nextList.sort((a, b) => {
          const keyA = `${a.date} ${a.time}`;
          const keyB = `${b.date} ${b.time}`;
          return keyB.localeCompare(keyA);
        });

        if (isInitialLoadRef.current) {
          const initialSet = new Set<string>();
          for (const item of nextList) {
            initialSet.add(item.id);
          }
          knownIdsRef.current = initialSet;
          isInitialLoadRef.current = false;
        } else {
          const addedDocs: AppointmentRecord[] = [];
          for (const change of snapshot.docChanges()) {
            if (change.type === 'added' && !knownIdsRef.current.has(change.doc.id)) {
              knownIdsRef.current.add(change.doc.id);
              const data = change.doc.data() as Omit<AppointmentRecord, 'id'>;
              addedDocs.push({ id: change.doc.id, ...data });
            }
          }

          if (addedDocs.length > 0) {
            const latest = addedDocs[0];
            setLiveAlert({
              id: latest.id,
              clientName: latest.clientName,
              serviceName: latest.serviceName,
              barberName: latest.barberName,
              date: latest.date,
              time: latest.time,
            });
            setUnreadCount((prev) => prev + addedDocs.length);
            setHighlightedIds((prev) => {
              const updated = new Set(prev);
              for (const docItem of addedDocs) {
                updated.add(docItem.id);
              }
              return updated;
            });

            if (soundEnabledRef.current) {
              void playNewBookingChime();
            }

            setTimeout(() => {
              setHighlightedIds((prev) => {
                const updated = new Set(prev);
                for (const docItem of addedDocs) {
                  updated.delete(docItem.id);
                }
                return updated;
              });
            }, 15000);
          }
        }

        setAppointments(nextList);
        setLoadingData(false);
      },
      (error) => {
        setLoadingData(false);
        try {
          handleFirestoreError(error, OperationType.LIST, 'appointments');
        } catch (wrapped) {
          setAsyncBoundaryError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => unsubscribe();
  }, [adminToken, authReady, isFirebaseAdmin]);

  const handleSetupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError('');
    await unlockAudioContext();

    if (passwordInput.length < 6) {
      setAuthError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Las contraseñas no coinciden.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'No se pudo configurar la contraseña.');
        return;
      }
      setPasswordInput('');
      setConfirmPasswordInput('');
      onSetAdminToken(data.token);
    } catch {
      setAuthError('Error de red al guardar la contraseña.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError('');
    await unlockAudioContext();

    if (!passwordInput) {
      setAuthError('Introduce la contraseña de administración.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Contraseña incorrecta.');
        return;
      }
      setPasswordInput('');
      onSetAdminToken(data.token);
    } catch {
      setAuthError('Error de red al verificar la contraseña.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleToggleSound = async () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    if (next) {
      await unlockAudioContext();
    }
  };

  const handleTestAlert = async () => {
    await unlockAudioContext();
    setLiveAlert({
      id: 'test-alert',
      clientName: 'Prueba de Recepción',
      serviceName: 'Corte de Autor a Tijera',
      barberName: 'Mateo Valdivia',
      date: new Date().toISOString().slice(0, 10),
      time: '18:15',
      isTest: true,
    });
    if (soundEnabled) {
      await playNewBookingChime();
    }
  };

  const handleStatusChange = async (appt: AppointmentRecord, nextStatus: AppointmentStatus) => {
    if (appt.status === nextStatus) return;
    setMutationError('');
    setBusyId(appt.id);

    try {
      if (nextStatus === 'cancelada') {
        const batch = writeBatch(db);
        batch.update(doc(db, 'appointments', appt.id), {
          status: 'cancelada',
          updatedAt: serverTimestamp(),
        });
        batch.delete(doc(db, 'bookedSlots', appt.slotId));
        await batch.commit();
      } else if (appt.status === 'cancelada' && nextStatus === 'confirmada') {
        const slotRef = doc(db, 'bookedSlots', appt.slotId);
        const existingSlot = await getDoc(slotRef);
        if (existingSlot.exists()) {
          setMutationError(
            'Ese horario ya fue reservado por otro cliente y no se puede reactivar.',
          );
          setBusyId('');
          return;
        }
        const batch = writeBatch(db);
        batch.update(doc(db, 'appointments', appt.id), {
          status: 'confirmada',
          updatedAt: serverTimestamp(),
        });
        batch.set(slotRef, {
          barberId: appt.barberId,
          date: appt.date,
          time: appt.time,
          appointmentId: appt.id,
          createdAt: serverTimestamp(),
        });
        await batch.commit();
      } else {
        await updateDoc(doc(db, 'appointments', appt.id), {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.UPDATE, `appointments/${appt.id}`);
      } catch (wrapped) {
        setAsyncBoundaryError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    } finally {
      setBusyId('');
    }
  };

  const filteredAppointments = useMemo(() => {
    const queryLower = searchTerm.trim().toLowerCase();
    return appointments.filter((item) => {
      if (statusFilter !== 'todas' && item.status !== statusFilter) return false;
      if (barberFilter !== 'todos' && item.barberId !== barberFilter) return false;
      if (!queryLower) return true;
      return (
        item.clientName.toLowerCase().includes(queryLower) ||
        item.clientPhone.toLowerCase().includes(queryLower) ||
        item.clientEmail.toLowerCase().includes(queryLower) ||
        item.serviceName.toLowerCase().includes(queryLower) ||
        item.barberName.toLowerCase().includes(queryLower) ||
        item.date.includes(queryLower)
      );
    });
  }, [appointments, statusFilter, barberFilter, searchTerm]);

  const metrics = useMemo(() => {
    let confirmed = 0;
    let completed = 0;
    let projectedRevenue = 0;
    for (const item of appointments) {
      if (item.status === 'confirmada') {
        confirmed += 1;
        projectedRevenue += item.servicePrice;
      } else if (item.status === 'completada') {
        completed += 1;
        projectedRevenue += item.servicePrice;
      }
    }
    return {
      total: appointments.length,
      confirmed,
      completed,
      projectedRevenue,
    };
  }, [appointments]);

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#171614] flex flex-col">
      {/* Top Bar Contract for Admin Console */}
      <header className="sticky top-0 z-40 bg-[#141413] text-[#FAF9F6] border-b border-stone-800">
        <div className="max-w-[1280px] mx-auto px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigateHome();
              }}
              className="font-display text-2xl font-semibold tracking-tight text-[#FAF9F6] hover:text-[#C59B5F] transition-colors"
            >
              Casa Navaja
            </a>
            <span className="text-stone-600" aria-hidden="true">
              /
            </span>
            <span className="text-sm text-stone-300 font-medium">Administración</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {adminToken && (
              <>
                <button
                  type="button"
                  onClick={handleToggleSound}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-stone-700 text-stone-200 hover:border-stone-500 transition-colors whitespace-nowrap shrink-0"
                >
                  {soundEnabled ? (
                    <Volume2 className="w-3.5 h-3.5 text-[#C59B5F]" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 text-stone-500" />
                  )}
                  <span className="hidden sm:inline">
                    {soundEnabled ? 'Sonido activo' : 'Silenciado'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleTestAlert}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-stone-700 text-stone-200 hover:border-stone-500 transition-colors whitespace-nowrap shrink-0"
                >
                  <Bell className="w-3.5 h-3.5 text-[#C59B5F]" />
                  <span>Probar alerta</span>
                </button>

                <button
                  type="button"
                  onClick={() => onSetAdminToken(null)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-stone-800 text-stone-200 hover:bg-stone-700 transition-colors whitespace-nowrap shrink-0"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Bloquear</span>
                </button>
              </>
            )}

            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigateHome();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#FAF9F6] text-[#141413] rounded-lg hover:bg-[#C59B5F] transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Volver al salón</span>
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1280px] w-full mx-auto px-6 lg:px-10 py-10 lg:py-14">
        {/* Step 1: Server-Verified Password Gate */}
        {!adminToken ? (
          <div className="max-w-md mx-auto mt-8 bg-white border border-stone-200 rounded-2xl p-8">
            {statusLoading ? (
              <p className="text-sm text-stone-500">Comprobando acceso al panel...</p>
            ) : !passcodeConfigured ? (
              <form onSubmit={handleSetupSubmit} className="space-y-5">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#8C5E23]">Configuración Inicial</p>
                  <h1 className="font-display text-3xl font-semibold text-[#171614]">
                    Crear contraseña de /admin
                  </h1>
                  <p className="text-sm text-stone-600 leading-relaxed">
                    Define la contraseña que protegerá la agenda en tiempo real del salón.
                  </p>
                </div>

                <div>
                  <label htmlFor="setup-password" className="block text-xs text-stone-600 mb-1.5">
                    Nueva contraseña (mínimo 6 caracteres)
                  </label>
                  <input
                    id="setup-password"
                    type="password"
                    required
                    minLength={6}
                    maxLength={128}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8C5E23]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="setup-password-confirm"
                    className="block text-xs text-stone-600 mb-1.5"
                  >
                    Confirmar contraseña
                  </label>
                  <input
                    id="setup-password-confirm"
                    type="password"
                    required
                    minLength={6}
                    maxLength={128}
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8C5E23]"
                  />
                </div>

                {authError && (
                  <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                    {authError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-3 px-5 text-sm font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-[#8C5E23] transition-colors disabled:opacity-50"
                >
                  {authSubmitting ? 'Guardando...' : 'Guardar contraseña y entrar'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleLoginSubmit} className="space-y-5">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#8C5E23]">Área Protegida</p>
                  <h1 className="font-display text-3xl font-semibold text-[#171614]">
                    Acceso Administración
                  </h1>
                  <p className="text-sm text-stone-600 leading-relaxed">
                    Introduce la contraseña del salón para abrir la agenda en tiempo real.
                  </p>
                </div>

                <div>
                  <label htmlFor="admin-password" className="block text-xs text-stone-600 mb-1.5">
                    Contraseña
                  </label>
                  <input
                    id="admin-password"
                    type="password"
                    required
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8C5E23]"
                  />
                </div>

                {authError && (
                  <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                    {authError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-3 px-5 text-sm font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-[#8C5E23] transition-colors disabled:opacity-50"
                >
                  {authSubmitting ? 'Verificando...' : 'Desbloquear panel'}
                </button>
              </form>
            )}
          </div>
        ) : !authReady ? (
          <div className="p-8 rounded-2xl border border-stone-200 bg-white text-sm text-stone-500">
            Verificando credenciales de Firestore...
          </div>
        ) : !isFirebaseAdmin ? (
          <div className="max-w-xl mx-auto mt-8 bg-white border border-stone-200 rounded-2xl p-8 space-y-5">
            <div className="space-y-2">
              <p className="text-xs font-medium text-[#8C5E23]">Verificación de Base de Datos</p>
              <h1 className="font-display text-3xl font-semibold text-[#171614]">
                Conecta tu cuenta administradora
              </h1>
              <p className="text-sm text-stone-600 leading-relaxed">
                Para leer todas las reservas en tiempo real desde Firestore y actualizar su estado,
                inicia sesión con el correo autorizado del salón ({ADMIN_EMAIL}).
              </p>
            </div>

            {user && (
              <p className="text-xs text-stone-600 bg-[#EFECE6] border border-stone-200 rounded-lg p-3">
                Sesión actual: <span className="font-medium">{user.email}</span> (sin permisos de
                administración).
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={async () => {
                  await unlockAudioContext();
                  await signInWithPopup(auth, googleProvider);
                }}
                className="px-5 py-3 text-sm font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-[#8C5E23] transition-colors"
              >
                Conectar con Google
              </button>

              {user && (
                <button
                  type="button"
                  onClick={() => signOut(auth)}
                  className="px-4 py-3 text-xs font-medium text-stone-700 border border-stone-300 rounded-lg hover:border-[#171614] transition-colors"
                >
                  Cerrar sesión actual
                </button>
              )}
            </div>
          </div>
        ) : (
          /* Step 3: Live Firestore Admin Console */
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <p className="text-sm text-[#8C5E23] font-medium mb-1">
                  Agenda en Tiempo Real · Firestore
                </p>
                <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#171614]">
                  Control de Reservas
                </h1>
              </div>

              <div className="flex items-center gap-3 text-xs text-stone-600">
                <span>Conectado como {user?.email}</span>
                {unreadCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => setUnreadCount(0)}
                      className="font-medium text-[#8C5E23] underline underline-offset-4"
                    >
                      {unreadCount} {unreadCount === 1 ? 'nueva' : 'nuevas'} (marcar vistas)
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Real-time New Booking Alert Banner */}
            {liveAlert && (
              <div
                role="status"
                aria-live="polite"
                className="p-5 rounded-2xl bg-[#171614] text-[#FAF9F6] border border-[#8C5E23] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="flex items-start gap-3.5">
                  <BellRing className="w-5 h-5 text-[#C59B5F] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-white">
                      {liveAlert.isTest
                        ? 'Alerta de prueba activada'
                        : 'Nueva reserva recibida en tiempo real'}
                    </p>
                    <p className="text-xs text-stone-300">
                      <span className="font-medium text-white">{liveAlert.clientName}</span> —{' '}
                      {liveAlert.serviceName} con {liveAlert.barberName} ·{' '}
                      <span className="font-mono tabular-nums">
                        {liveAlert.date} {liveAlert.time}
                      </span>
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setLiveAlert(null)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-stone-800 text-stone-200 rounded-lg hover:bg-stone-700 transition-colors self-start sm:self-auto whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Descartar</span>
                </button>
              </div>
            )}

            {/* 4-Column Summary KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-5 bg-white border border-stone-200 rounded-xl">
                <p className="text-xs text-stone-500 mb-1">Total registradas</p>
                <p className="font-mono text-2xl font-medium text-[#171614] tabular-nums">
                  {metrics.total}
                </p>
              </div>
              <div className="p-5 bg-white border border-stone-200 rounded-xl">
                <p className="text-xs text-stone-500 mb-1">Confirmadas pendientes</p>
                <p className="font-mono text-2xl font-medium text-[#8C5E23] tabular-nums">
                  {metrics.confirmed}
                </p>
              </div>
              <div className="p-5 bg-white border border-stone-200 rounded-xl">
                <p className="text-xs text-stone-500 mb-1">Completadas</p>
                <p className="font-mono text-2xl font-medium text-emerald-700 tabular-nums">
                  {metrics.completed}
                </p>
              </div>
              <div className="p-5 bg-white border border-stone-200 rounded-xl">
                <p className="text-xs text-stone-500 mb-1">Ingresos activos</p>
                <p className="font-mono text-2xl font-medium text-[#171614] tabular-nums">
                  {metrics.projectedRevenue} €
                </p>
              </div>
            </div>

            {/* Filter & Search Toolbar */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div
                role="tablist"
                aria-label="Filtrar por estado"
                className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-lg border border-stone-200 self-start"
              >
                {(
                  [
                    { id: 'todas', label: 'Todas' },
                    { id: 'confirmada', label: 'Confirmadas' },
                    { id: 'completada', label: 'Completadas' },
                    { id: 'cancelada', label: 'Canceladas' },
                  ] as const
                ).map((tab) => {
                  const isActive = statusFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setStatusFilter(tab.id)}
                      className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-white text-[#171614] shadow-sm'
                          : 'text-stone-600 hover:text-[#171614]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Buscar cliente, teléfono o fecha..."
                    aria-label="Buscar reservas"
                    className="w-full sm:w-64 pl-9 pr-3.5 py-2 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8C5E23]"
                  />
                </div>

                <select
                  aria-label="Filtrar por barbero"
                  value={barberFilter}
                  onChange={(e) => setBarberFilter(e.target.value)}
                  className="px-3.5 py-2 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8C5E23]"
                >
                  <option value="todos">Todos los barberos</option>
                  {BARBERS.map((barber) => (
                    <option key={barber.id} value={barber.id}>
                      {barber.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {mutationError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{mutationError}</span>
              </div>
            )}

            {/* Reservations Table */}
            {loadingData ? (
              <div className="bg-white border border-stone-200 rounded-2xl p-6 space-y-3">
                {[1, 2, 3].map((row) => (
                  <div key={row} className="h-12 bg-stone-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : filteredAppointments.length === 0 ? (
              <div className="bg-white border border-stone-200 rounded-2xl p-10 text-center space-y-2">
                <p className="font-display text-2xl font-semibold text-[#171614]">
                  No hay reservas que coincidan
                </p>
                <p className="text-sm text-stone-600">
                  Cuando los clientes reserven online aparecerán aquí al instante sin recargar la
                  página.
                </p>
              </div>
            ) : (
              <div className="bg-white border border-stone-200 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-stone-200 bg-[#FAF9F6] text-xs font-medium text-stone-500">
                        <th className="py-3.5 px-4">Fecha y Hora</th>
                        <th className="py-3.5 px-4">Cliente</th>
                        <th className="py-3.5 px-4">Servicio</th>
                        <th className="py-3.5 px-4">Barbero</th>
                        <th className="py-3.5 px-4 text-right">Importe</th>
                        <th className="py-3.5 px-4">Estado</th>
                        <th className="py-3.5 px-4 text-right">Cambiar Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 text-sm">
                      {filteredAppointments.map((appt) => {
                        const statusInfo = STATUS_META[appt.status];
                        const isNewHighlight = highlightedIds.has(appt.id);
                        const isBusy = busyId === appt.id;
                        return (
                          <tr
                            key={appt.id}
                            className={`transition-colors ${
                              isNewHighlight ? 'bg-[#EFECE6]' : 'hover:bg-stone-50/80'
                            }`}
                          >
                            <td className="py-3.5 px-4 whitespace-nowrap font-mono text-xs text-[#171614] tabular-nums">
                              <span className="block font-medium">{appt.date}</span>
                              <span className="text-stone-500">{appt.time}</span>
                            </td>

                            <td className="py-3.5 px-4">
                              <p className="font-medium text-[#171614]">{appt.clientName}</p>
                              <p className="text-xs text-stone-500 font-mono tabular-nums">
                                {appt.clientPhone}
                              </p>
                              {appt.notes && (
                                <p className="text-xs text-stone-500 mt-1 max-w-xs truncate">
                                  Nota: {appt.notes}
                                </p>
                              )}
                            </td>

                            <td className="py-3.5 px-4">
                              <p className="text-[#171614]">{appt.serviceName}</p>
                              <p className="text-xs text-stone-500 font-mono tabular-nums">
                                {appt.serviceDuration} min
                              </p>
                            </td>

                            <td className="py-3.5 px-4 text-stone-700 whitespace-nowrap">
                              {appt.barberName}
                            </td>

                            <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#171614] whitespace-nowrap">
                              {appt.servicePrice} €
                            </td>

                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <span className={`text-xs font-medium ${statusInfo.textClass}`}>
                                {statusInfo.label}
                              </span>
                            </td>

                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <select
                                aria-label={`Cambiar estado de reserva de ${appt.clientName}`}
                                value={appt.status}
                                disabled={isBusy}
                                onChange={(e) =>
                                  handleStatusChange(appt, e.target.value as AppointmentStatus)
                                }
                                className="px-2.5 py-1.5 text-xs bg-[#FAF9F6] border border-stone-300 rounded-lg text-[#171614] focus:outline-none focus:ring-2 focus:ring-[#8C5E23] disabled:opacity-50"
                              >
                                <option value="confirmada">Confirmada</option>
                                <option value="completada">Completada</option>
                                <option value="cancelada">Cancelada</option>
                              </select>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
