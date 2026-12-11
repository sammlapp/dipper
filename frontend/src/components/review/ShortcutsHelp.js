import { Modal, Box, Typography, IconButton } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';

const cssVar = (name) => getComputedStyle(document.body).getPropertyValue(`--${name}`).trim();

const Row = ({ keys, children }) => (
  <div className="shortcut-item">
    <span>{keys.map((k, i) => <span key={k}>{i > 0 && ' + '}<kbd>{k}</kbd></span>)}</span>
    <span>{children}</span>
  </div>
);

function ShortcutsHelp({ open, onClose, taskMode, hasTask }) {
  return (
    <Modal open={open} onClose={onClose}>
      <Box sx={{
        position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
        width: { xs: '90%', sm: 620 }, maxHeight: '80vh', bgcolor: cssVar('panel-bg'),
        border: `1px solid ${cssVar('border-color')}`, borderRadius: '8px', boxShadow: 24, overflow: 'auto',
        fontFamily: 'var(--app-font)',
      }}>
        <div className="shortcuts-help-modal">
          <div className="shortcuts-help-header">
            <Typography variant="h6" component="h2" sx={{ fontFamily: 'var(--app-font)', fontWeight: 600 }}>Keyboard shortcuts</Typography>
            <IconButton onClick={onClose}><CloseIcon /></IconButton>
          </div>
          <div className="shortcuts-help-content">
            <div className="shortcuts-section">
              <h3>Annotate</h3>
              <div className="shortcuts-list">
                <Row keys={['A']}>Yes, then next clip</Row>
                <Row keys={['S']}>No, then next clip</Row>
                <Row keys={['D']}>Uncertain, then next clip</Row>
                <Row keys={['F']}>Reset to unlabeled, then next clip</Row>
                <Row keys={['Shift', 'A/S/D/F']}>Label every unlabeled clip on the page (F: reset all)</Row>
                <Row keys={['Ctrl/Cmd', 'Z']}>Undo the last label change</Row>
                <Row keys={['Space']}>Play / pause the active clip</Row>
              </div>
            </div>
            <div className="shortcuts-section">
              <h3>Navigate</h3>
              <div className="shortcuts-list">
                <Row keys={['J']}>Previous clip</Row>
                <Row keys={['K']}>Next clip</Row>
                <Row keys={['U']}>{taskMode ? 'Previous page (the last page of the previous bin from a bin\'s first page)' : 'Previous page'}</Row>
                <Row keys={['I']}>{taskMode ? 'Next page (the first page of the next bin from a bin\'s last page)' : 'Next page'}</Row>
                {taskMode && <Row keys={['O']}>Previous bin</Row>}
                {taskMode && <Row keys={['P']}>Next bin</Row>}
                {taskMode && <Row keys={['Shift', 'U/I']}>Previous / next species</Row>}
                {hasTask && <Row keys={['G']}>Stratify into site/date bins, or page through all clips (review tasks)</Row>}
                <Row keys={['N']}>{taskMode ? 'Next unfinished bin' : 'Next page'}</Row>
                <Row keys={['Click']}>Select clip (Ctrl/Cmd or Shift for several; labels then apply to all)</Row>
                <Row keys={['Esc']}>Clear multi-selection; otherwise (annotation task) open the focus view of the active clip, and Esc again returns to the grid</Row>
              </div>
            </div>
            <div className="shortcuts-section">
              <h3>File and view</h3>
              <div className="shortcuts-list">
                <Row keys={['Ctrl/Cmd', 'O']}>Open a review task or annotation CSV</Row>
                <Row keys={['Ctrl/Cmd', 'S']}>Save</Row>
                <Row keys={['Ctrl/Cmd', ',']}>Settings</Row>
                <Row keys={['Ctrl/Cmd', 'Shift', 'C']}>Show / hide comment boxes</Row>
                <Row keys={['Ctrl/Cmd', '+']}>Fewer columns (zoom in)</Row>
                <Row keys={['Ctrl/Cmd', '-']}>More columns (zoom out)</Row>
                <Row keys={['?']}>This help</Row>
              </div>
            </div>
            <div className="shortcuts-note"><p>Shortcuts are ignored while typing in a text field. They can be disabled in Settings.</p></div>
          </div>
        </div>
      </Box>
    </Modal>
  );
}

export default ShortcutsHelp;
