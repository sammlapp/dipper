import { createTheme } from '@mui/material/styles';

// One MUI theme for light and dark mode: colors come from the CSS variables in App.css, which
// body.dark-mode redefines. It gives every MUI component the look of the Project / Review /
// Soundscape pages (white cards with a 1px line, small radii, teal-dark primary, no uppercase buttons).
const font = 'var(--app-font)';
const radius = 6;

const theme = createTheme({
  palette: {
    primary: { main: '#395756' },
    secondary: { main: '#4f5d75' },
    error: { main: '#cf7a6b' },
    success: { main: '#91b487' },
    warning: { main: '#c9a227' },
    info: { main: '#4f5d75' },
    // MUI derives colors from palette values (alpha(), darken()), which rejects var(): the palette stays
    // plain light-mode hex and the component overrides below carry the theme-aware variables
    text: { primary: '#2b3b3a', secondary: '#6b7280' },
    divider: '#dcdad4',
    background: { default: '#f6f5f2', paper: '#ffffff' },
  },
  shape: { borderRadius: radius },
  typography: {
    fontFamily: font,
    fontSize: 13,
    button: { textTransform: 'none', fontWeight: 500, letterSpacing: 0 },
    h6: { fontWeight: 600, fontSize: '1.05rem' },
    subtitle1: { fontWeight: 600 },
  },
  components: {
    MuiButtonBase: { defaultProps: { disableRipple: true } },
    MuiButton: {
      defaultProps: { disableElevation: true, size: 'small' },
      styleOverrides: {
        root: { borderRadius: radius, padding: '5px 12px', lineHeight: 1.4, fontSize: '0.85rem' },
        contained: {
          backgroundColor: 'var(--primary-button-bg)',
          color: '#fff',
          '&:hover': { backgroundColor: 'var(--primary-button-bg)', filter: 'brightness(1.12)' },
          '&.Mui-disabled': { backgroundColor: 'var(--surface-secondary)', color: 'var(--text-secondary)', opacity: 0.7 },
        },
        containedError: { backgroundColor: 'var(--no)', '&:hover': { backgroundColor: 'var(--no)', filter: 'brightness(1.08)' } },
        outlined: {
          color: 'var(--text-primary)',
          borderColor: 'var(--border-color)',
          backgroundColor: 'var(--panel-bg)',
          '&:hover': { borderColor: 'var(--text-secondary)', backgroundColor: 'var(--panel-bg)' },
        },
        outlinedError: { color: 'var(--no)', borderColor: 'var(--no)', '&:hover': { borderColor: 'var(--no)', backgroundColor: 'var(--hover-bg)' } },
        text: { color: 'var(--dark-accent)', '&:hover': { backgroundColor: 'var(--hover-bg)' } },
      },
    },
    MuiIconButton: { styleOverrides: { root: { borderRadius: radius, '&:hover': { backgroundColor: 'var(--hover-bg)' } } } },
    MuiTextField: { defaultProps: { size: 'small' } },
    MuiFormControl: { defaultProps: { size: 'small' } },
    MuiInputLabel: { styleOverrides: { root: { fontSize: '0.85rem', color: 'var(--text-secondary)', '&.Mui-focused': { color: 'var(--dark-accent)' } } } },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: radius,
          backgroundColor: 'var(--input-bg)',
          '& .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--border-color)' },
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--text-secondary)' },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--dark-accent)', borderWidth: 1 },
        },
      },
    },
    MuiFormHelperText: { styleOverrides: { root: { color: 'var(--text-secondary)', marginLeft: 2 } } },
    MuiSelect: { styleOverrides: { icon: { color: 'var(--text-secondary)' } } },
    MuiMenu: { styleOverrides: { paper: { borderRadius: radius, boxShadow: '0 4px 16px var(--panel-shadow)', border: '1px solid var(--border-color)' } } },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          fontSize: '0.85rem',
          minHeight: 32,
          '&:hover': { backgroundColor: 'var(--hover-bg)' },
          '&.Mui-selected, &.Mui-selected:hover': { backgroundColor: 'var(--hover-bg)', fontWeight: 600 },
        },
      },
    },
    MuiTypography: { styleOverrides: { root: { color: 'var(--text-primary)' }, colorTextSecondary: { color: 'var(--text-secondary)' } } },
    MuiPaper: { styleOverrides: { root: { backgroundImage: 'none', backgroundColor: 'var(--panel-bg)', color: 'var(--text-primary)' } } },
    MuiCard: {
      defaultProps: { elevation: 0 },
      styleOverrides: { root: { borderRadius: 10, boxShadow: 'var(--card-shadow)', border: 'none', backgroundColor: 'var(--panel-bg)' } },
    },
    MuiCardContent: { styleOverrides: { root: { padding: '16px 18px', '&:last-child': { paddingBottom: 16 } } } },
    MuiDialog: { styleOverrides: { paper: { borderRadius: 10, boxShadow: '0 12px 40px var(--panel-shadow)', border: '1px solid var(--border-color)' } } },
    MuiDialogTitle: { styleOverrides: { root: { fontSize: '1.05rem', fontWeight: 600, padding: '16px 20px 8px' } } },
    MuiDialogContent: { styleOverrides: { root: { padding: '8px 20px' } } },
    MuiDialogActions: { styleOverrides: { root: { padding: '12px 20px 16px', gap: 4 } } },
    MuiDivider: { styleOverrides: { root: { borderColor: 'var(--border-color)' } } },
    MuiTabs: {
      styleOverrides: {
        root: { minHeight: 36, borderBottom: '1px solid var(--border-color)' },
        indicator: { height: 2, backgroundColor: 'var(--primary-button-bg)' },
      },
    },
    MuiTab: {
      styleOverrides: {
        root: {
          minHeight: 36,
          padding: '6px 16px',
          fontSize: '0.85rem',
          fontWeight: 600,
          color: 'var(--text-secondary)',
          '&.Mui-selected': { color: 'var(--text-primary)' },
        },
      },
    },
    MuiCheckbox: {
      styleOverrides: { root: { color: 'var(--text-secondary)', '&.Mui-checked, &.MuiCheckbox-indeterminate': { color: 'var(--primary-button-bg)' } } },
    },
    MuiRadio: {
      styleOverrides: { root: { color: 'var(--text-secondary)', '&.Mui-checked': { color: 'var(--primary-button-bg)' } } },
    },
    MuiSwitch: {
      styleOverrides: {
        switchBase: { '&.Mui-checked': { color: '#fff' }, '&.Mui-checked + .MuiSwitch-track': { backgroundColor: 'var(--primary-button-bg)', opacity: 1 } },
        track: { backgroundColor: 'var(--text-secondary)' },
      },
    },
    MuiSlider: {
      styleOverrides: {
        root: { color: 'var(--primary-button-bg)' },
        rail: { backgroundColor: 'var(--border-color)', opacity: 1 },
      },
    },
    MuiLinearProgress: {
      styleOverrides: { root: { borderRadius: 4, height: 8, backgroundColor: 'var(--unlabeled)' }, bar: { borderRadius: 4, backgroundColor: 'var(--dark-accent)' } },
    },
    MuiCircularProgress: { styleOverrides: { root: { color: 'var(--dark-accent)' } } },
    MuiChip: {
      styleOverrides: {
        root: { borderRadius: 999, fontWeight: 600, fontSize: '0.75rem', backgroundColor: 'var(--surface-secondary)', color: 'var(--text-secondary)' },
        outlined: { backgroundColor: 'transparent', borderColor: 'var(--border-color)' },
      },
    },
    MuiAlert: {
      styleOverrides: {
        root: { borderRadius: radius, fontSize: '0.85rem', alignItems: 'center', border: '1px solid var(--border-color)', backgroundImage: 'none', color: 'var(--text-primary)' },
        standardInfo: { backgroundColor: 'var(--chip-run-bg)', borderColor: 'transparent', '& .MuiAlert-icon': { color: 'var(--chip-run)' } },
        standardSuccess: { backgroundColor: 'var(--chip-yes-bg)', borderColor: 'transparent', '& .MuiAlert-icon': { color: 'var(--chip-yes)' } },
        standardWarning: { backgroundColor: 'var(--chip-unc-bg)', borderColor: 'transparent', '& .MuiAlert-icon': { color: 'var(--chip-unc)' } },
        standardError: { backgroundColor: 'var(--chip-no-bg)', borderColor: 'transparent', '& .MuiAlert-icon': { color: 'var(--chip-no)' } },
      },
    },
    MuiTooltip: {
      styleOverrides: { tooltip: { backgroundColor: '#2b3b3a', fontSize: '0.75rem', borderRadius: radius }, arrow: { color: '#2b3b3a' } },
    },
    MuiAccordion: {
      defaultProps: { disableGutters: true, elevation: 0 },
      styleOverrides: { root: { boxShadow: 'var(--card-shadow)', borderRadius: 10, '&:before': { display: 'none' }, '&.Mui-expanded': { margin: 0 } } },
    },
  },
});

export default theme;
