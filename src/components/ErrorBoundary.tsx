import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error.message || 'Ha ocurrido un error inesperado.',
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
  }

  private handleReload = () => {
    this.setState({ hasError: false, errorMessage: '' });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      let friendlyMessage =
        'No pudimos completar esta operación en este momento. Por favor, recarga la página o inténtalo de nuevo.';

      if (this.state.errorMessage.includes('Quota exceeded')) {
        friendlyMessage =
          'Se ha alcanzado el límite diario de lecturas de la base de datos. Inténtalo nuevamente mañana.';
      } else if (this.state.errorMessage.includes('Missing or insufficient permissions')) {
        friendlyMessage =
          'No tienes permisos suficientes para realizar esta acción. Verifica tu sesión e inténtalo de nuevo.';
      }

      return (
        <div className="min-h-screen bg-[#FAF9F6] text-[#171614] flex items-center justify-center px-6 py-16">
          <div className="max-w-md w-full border border-stone-200 bg-white p-8 rounded-xl shadow-sm">
            <h1 className="font-display text-3xl font-semibold tracking-tight text-[#171614] mb-3">
              Algo salió mal
            </h1>
            <p className="text-sm text-stone-600 leading-relaxed mb-6">{friendlyMessage}</p>
            <button
              type="button"
              onClick={this.handleReload}
              className="px-5 py-2.5 text-sm font-medium bg-[#171614] text-[#FAF9F6] rounded-lg hover:bg-[#2C2A26] transition-colors"
            >
              Recargar página
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
