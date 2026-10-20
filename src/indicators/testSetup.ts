import { provideStudies } from './registry';
import * as studyLib from './studyLib';

// Tests compute indicators synchronously from the start, as the server does.
provideStudies(studyLib);
