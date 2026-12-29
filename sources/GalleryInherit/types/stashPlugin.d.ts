import type React from "@types/react";
import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";

declare global {
  interface Window {
    PluginApi: IPluginApi;
  }

  /**
   * Les props communes aux quatre selects que le plugin patche.
   *
   * `onSelect` est la seule qui compte : dans GalleryEditPanel, c'est l'une des
   * enveloppes onSetStudio / onSetPerformers / onSetTags / onSetScenes, qui
   * mettent à jour d'un même geste l'état local du widget et la valeur formik.
   * Elle reçoit des objets entiers, que l'enveloppe réduit elle-même en ids.
   *
   * Le type des objets est laissé volontairement large : le select rend des
   * pastilles à partir de ce qu'on lui donne, et selon l'appelant ces objets
   * viennent de fragments différents.
   */
  interface ISelectProps {
    values?: any[];
    onSelect?: (items: any[]) => void;
    isMulti?: boolean;
    [key: string]: unknown;
  }
}

interface IPluginApi {
  React: typeof React;
  libraries: {
    Bootstrap: {
      Button: React.FC<any>;
      Dropdown: React.FC<any> & {
        Toggle: React.FC<any>;
        Menu: React.FC<any>;
        Item: React.FC<any>;
      };
    };
    FontAwesomeSolid: {
      faClone: IconDefinition;
      faSpinner: IconDefinition;
    };
    /**
     * Exposé par pluginApi.tsx. On l'utilise plutôt que
     * PluginApi.components.Icon : les bibliothèques sont disponibles dès le
     * chargement, alors que le registre de composants peut être incomplet
     * après un rechargement forcé (stash#5479).
     */
    ReactFontAwesome: {
      FontAwesomeIcon: React.FC<{
        icon: IconDefinition;
        className?: string;
        spin?: boolean;
      }>;
    };
  };
  hooks: {
    /** Renvoie les deux fonctions de notification de Stash. */
    useToast: () => {
      success: (message: React.ReactNode) => void;
      error: (error: unknown) => void;
    };
  };
  patch: {
    instead: (
      component: string,
      fn: (
        props: ISelectProps,
        _: object,
        Original: React.FC<any>
      ) => React.JSX.Element[]
    ) => void;
  };
}
