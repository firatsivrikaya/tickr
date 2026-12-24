use crate::app::App;

impl App {
    pub fn open_seasonals(&mut self, _id: u64) {}
    pub fn open_options(&mut self, _id: u64) {}
    pub fn sync_options(&mut self, _id: u64) {}
    pub fn open_yields(&mut self) {}
    pub fn open_stock_calendar(&mut self) {}
    pub fn open_heatmap(&mut self) {}
    pub fn open_report(&mut self, _id: u64) {}
    pub fn report_changed(&mut self, _id: u64) {}
    pub fn portfolio_changed(&mut self) {}
}
