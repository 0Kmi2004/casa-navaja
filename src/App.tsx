import { useCallback, useEffect, useState } from 'react';
import { User, onAuthStateChanged } from 'firebase/auth';
import { AdminPage } from './components/AdminPage';
import { AppointmentsPanel } from './components/AppointmentsPanel';
import { BarbersSection } from './components/BarbersSection';
import { BookingSection } from './components/BookingSection';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Footer } from './components/Footer';
import { GallerySection } from './components/GallerySection';
import { Hero } from './components/Hero';
import { Navbar } from './components/Navbar';
import { ServicesSection } from './components/ServicesSection';
import { BARBERS, Barber, BarberService, LookbookItem, SERVICES } from './data/barbershop';
import { auth } from './firebase';

function scrollToBooking() {
  const target = document.getElementById('reservar');
  if (target) {
    target.scrollIntoView({ behavior: 'smooth' });
  }
}

function isAdminPath(pathname: string): boolean {
  return pathname === '/admin' || pathname.startsWith('/admin/');
}

function BarbershopApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  // Bearer token strictly held in React memory (never localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const [selectedServiceId, setSelectedServiceId] = useState<string>(SERVICES[0].id);
  const [selectedBarberId, setSelectedBarberId] = useState<string>(BARBERS[0].id);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateTo = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
      setPathname(nextPath);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const handleSelectService = (service: BarberService) => {
    setSelectedServiceId(service.id);
    scrollToBooking();
  };

  const handleBookStyle = (item: LookbookItem) => {
    setSelectedServiceId(item.serviceId);
    setSelectedBarberId(item.barberId);
    scrollToBooking();
  };

  const handleSelectBarber = (barber: Barber) => {
    setSelectedBarberId(barber.id);
    scrollToBooking();
  };

  if (isAdminPath(pathname)) {
    return (
      <AdminPage
        user={user}
        authReady={authReady}
        adminToken={adminToken}
        onSetAdminToken={setAdminToken}
        onNavigateHome={() => navigateTo('/')}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#171614]">
      <Navbar onBookClick={scrollToBooking} />

      <main className="flex-1">
        <Hero onBookClick={scrollToBooking} />

        <ServicesSection
          selectedServiceId={selectedServiceId}
          onSelectService={handleSelectService}
        />

        <GallerySection onBookStyle={handleBookStyle} />

        <BarbersSection
          selectedBarberId={selectedBarberId}
          onSelectBarber={handleSelectBarber}
        />

        <BookingSection
          user={user}
          authReady={authReady}
          selectedServiceId={selectedServiceId}
          selectedBarberId={selectedBarberId}
          onChangeServiceId={setSelectedServiceId}
          onChangeBarberId={setSelectedBarberId}
        />

        <AppointmentsPanel user={user} authReady={authReady} />
      </main>

      <Footer onNavigateAdmin={() => navigateTo('/admin')} />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <BarbershopApp />
    </ErrorBoundary>
  );
}
