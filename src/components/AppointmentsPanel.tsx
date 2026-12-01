import { useEffect, useState } from 'react';
import { User, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { Calendar, Check, LogOut, X } from 'lucide-react';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isAdminUser,
} from '../firebase';

interface AppointmentsPanelProps {
  user: User | null;
  authReady: boolean;
}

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
  status: 'confirmada' | 'completada' | 'cancelada';
}

const STATUS_LABELS: Record<AppointmentRecord['status'], string> = {
  confirmada: 'Confirmada',
  completada: 'Completada',
  cancelada: 'Cancelada',
};

export function AppointmentsPanel({ user, authReady }: AppointmentsPanelProps) {
  const isAdmin = isAdminUser(user?.email, user?.emailVerified);
  const [viewMode, setViewMode] = useState<'mine' | 'admin'>('mine');
  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string>('');
  const [actionError, setActionError] = useState<string>('');
  const [asyncBoundaryError, setAsyncBoundaryError] = useState<Error | null>(null);

  if (asyncBoundaryError) {
    throw asyncBoundaryError;
  }

  useEffect(() => {
    if (!isAdmin && viewMode === 'admin') {
      setViewMode('mine');
    }
  }, [isAdmin, viewMode]);

  useEffect(() => {
    if (!authReady || !user) {
      setAppointments([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const baseCollection = collection(db, 'appointments');
    const q =
      viewMode === 'admin' && isAdmin
        ? query(baseCollection)
        : query(baseCollection, where('userId', '==', user.uid));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: AppointmentRecord[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Omit<AppointmentRecord, 'id'>;
          list.push({ id: docSnap.id, ...data });
        });
        list.sort((a, b) => {
          const keyA = `${a.date} ${a.time}`;
          const keyB = `${b.date} ${b.time}`;
          return keyA.localeCompare(keyB);
        });
        setAppointments(list);
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, 'appointments');
        } catch (wrapped) {
          setAsyncBoundaryError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      },
    );

    return () => unsubscribe();
  }, [authReady, user, viewMode, isAdmin]);

  const handleCancel = async (appt: AppointmentRecord) => {
    if (!user) return;
    setActionError('');
    setBusyId(appt.id);

    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'appointments', appt.id), {
        status: 'cancelada',
        updatedAt: serverTimestamp(),
      });
      batch.delete(doc(db, 'bookedSlots', appt.slotId));
      await batch.commit();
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

  const handleComplete = async (appt: AppointmentRecord) => {
    if (!isAdmin) return;
    setActionError('');
    setBusyId(appt.id);

    try {
      await updateDoc(doc(db, 'appointments', appt.id), {
        status: 'completada',
        updatedAt: serverTimestamp(),
      });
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

  return (
    <section id="mis-citas" className="py-16 lg:py-24 bg-[#FAF9F6]">
      <div className="max-w-[1280px] mx-auto px-6 lg:px-10">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
          <div>
            <p className="text-sm text-[#8C5E23] font-medium mb-2">Gestión de Reservas</p>
            <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#171614]">
              {viewMode === 'admin' && isAdmin ? 'Agenda del Salón' : 'Tus próximas citas'}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isAdmin && (
              <div
                role="tablist"
                aria-label="Modo de agenda"
                className="inline-flex items-center gap-1 p-1 bg-[#EFECE6] rounded-lg border border-stone-200"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'mine'}
                  onClick={() => setViewMode('mine')}
                  className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewMode === 'mine'
                      ? 'bg-white text-[#171614] shadow-sm'
                      : 'text-stone-600 hover:text-[#171614]'
                  }`}
                >
                  Mis Citas
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'admin'}
                  onClick={() => setViewMode('admin')}
                  className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewMode === 'admin'
                      ? 'bg-white text-[#171614] shadow-sm'
                      : 'text-stone-600 hover:text-[#171614]'
                  }`}
                >
                  Agenda del Salón
                </button>
              </div>
            )}

            {user && (
              <button
                type="button"
                onClick={() => signOut(auth)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:border-[#171614] transition-colors whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Cerrar sesión</span>
              </button>
            )}
          </div>
        </div>

        {!authReady ? (
          <div className="p-8 rounded-2xl border border-stone-200 bg-white text-sm text-stone-500">
            Cargando estado de sesión...
          </div>
        ) : !user ? (
          <div className="p-8 sm:p-10 rounded-2xl border border-stone-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="space-y-2 max-w-xl">
              <h3 className="font-display text-2xl font-semibold text-[#171614]">
                Consulta o cancela tus citas guardadas
              </h3>
              <p className="text-sm text-stone-600 leading-relaxed">
                Inicia sesión con la misma cuenta de Google que utilizaste al reservar para ver el
                historial y liberar tu horario si necesitas cambiarlo.
              </p>
            </div>
            <button
              type="button"
              onClick={() => signInWithPopup(auth, googleProvider)}
              className="px-5 py-3 text-sm font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-[#8C5E23] transition-colors whitespace-nowrap shrink-0"
            >
              Entrar con Google
            </button>
          </div>
        ) : loading ? (
          <div className="p-8 rounded-2xl border border-stone-200 bg-white text-sm text-stone-500">
            Sincronizando tus reservas...
          </div>
        ) : appointments.length === 0 ? (
          <div className="p-8 sm:p-10 rounded-2xl border border-stone-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <Calendar className="w-5 h-5 text-[#8C5E23] shrink-0 mt-1" />
              <div>
                <h3 className="font-display text-2xl font-semibold text-[#171614]">
                  Aún no tienes citas registradas
                </h3>
                <p className="text-sm text-stone-600 mt-1">
                  Cuando confirmes una reserva arriba, aparecerá aquí al instante.
                </p>
              </div>
            </div>
            <a
              href="#reservar"
              className="px-5 py-2.5 text-sm font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-[#8C5E23] transition-colors whitespace-nowrap shrink-0 text-center"
            >
              Reservar ahora
            </a>
          </div>
        ) : (
          <div className="space-y-4">
            {actionError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                {actionError}
              </p>
            )}

            <div className="divide-y divide-stone-200 border border-stone-200 rounded-2xl bg-white overflow-hidden">
              {appointments.map((appt) => {
                const isConfirmed = appt.status === 'confirmada';
                const isBusy = busyId === appt.id;
                return (
                  <div
                    key={appt.id}
                    className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500">
                        <span className="font-mono font-medium text-[#171614] tabular-nums">
                          {appt.date} · {appt.time}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            appt.status === 'confirmada'
                              ? 'text-[#8C5E23] font-medium'
                              : appt.status === 'completada'
                                ? 'text-emerald-700 font-medium'
                                : 'text-stone-500'
                          }
                        >
                          Estado: {STATUS_LABELS[appt.status]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{appt.servicePrice} €</span>
                      </div>

                      <h3 className="font-display text-2xl font-semibold text-[#171614]">
                        {appt.serviceName}
                      </h3>

                      <p className="text-sm text-stone-600">
                        Con <span className="font-medium text-[#171614]">{appt.barberName}</span>
                        {viewMode === 'admin' && isAdmin && (
                          <>
                            {' '}
                            · Cliente: <span className="font-medium">{appt.clientName}</span> (
                            <span className="font-mono tabular-nums">{appt.clientPhone}</span>)
                          </>
                        )}
                      </p>

                      {appt.notes && (
                        <p className="text-xs text-stone-500 pt-1">Nota: {appt.notes}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      {isAdmin && viewMode === 'admin' && isConfirmed && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleComplete(appt)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Marcar completada</span>
                        </button>
                      )}

                      {isConfirmed && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleCancel(appt)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-stone-700 bg-[#FAF9F6] border border-stone-300 rounded-lg hover:border-red-700 hover:text-red-800 transition-colors disabled:opacity-50"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>{isBusy ? 'Procesando...' : 'Cancelar cita'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
